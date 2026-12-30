/**
 * Kolibri support chat — the loader a site embeds.
 *
 *   <script>window.kolibriChat = { widget: '<id>', token: () => fetch('/my-token').then((r) => r.text()) };</script>
 *   <script src="https://kolibri.example.com/widget.js" async></script>
 *
 * It draws a button and nothing else. No request leaves the page, no cookie is
 * set and no frame exists until somebody clicks: then the chat opens in an
 * iframe served by Kolibri, which is where everything else happens. The
 * button lives in a shadow root, so the site's CSS cannot reach it and its
 * CSS cannot reach the site.
 *
 * One exception, for somebody who has already written: while their chat is not
 * finished, the site's next page opens the frame without showing it, so an
 * answer is seen where they are and not only where they asked. What says so is
 * one entry in this site's own storage, 'kolibri-chat.<widget>', which holds a
 * date and nothing about anybody; it goes when the chat is finished, and after
 * thirty days. Not on a signed widget: that would ask the site for a token on
 * every page.
 *
 * `widget` and `token` are read on the click; the button's looks when it is
 * drawn, so the config tag goes first. Options:
 *
 *   widget    the widget's id (required)
 *   token     a token, or a function returning one or a promise of one —
 *             signed widgets only; asked for on the first click, never before
 *   color     the button's colour, '#rrggbb' (the window takes the widget's own)
 *   label     a word on the button: 'Questions?' — without one it is a sign alone
 *   theme     'light' or 'dark'; left out, the window follows the page it stands
 *             on, read from the page's own background
 *   position  'right' (default) or 'left'
 *   launcher  false to draw no button; open it with window.KolibriChat.open()
 *   navigate  where the assistant may send the visitor in this site: a function
 *             given the path of one of the widget's screens — your router's
 *             push — or true to load that path. Left out, it sends nobody
 *             anywhere and a screen it names is just its name.
 *
 * The chat's header has a full-screen button wherever the screen is wider than
 * a phone; Escape, the same button or closing the chat brings it back.
 *
 * Plain ES5 on purpose: it runs on other people's pages, in whatever browser
 * their visitors have, and is served as it is written.
 */
(function () {
  'use strict';
  if (window.KolibriChat) return;

  var script = document.currentScript;
  var origin = script && script.src ? new URL(script.src, window.location.href).origin : window.location.origin;
  var frame = null;
  // The widget the frame was opened for. A site whose pages change without
  // reloading keeps this script, and the frame, from page to page.
  var frameWidget = null;
  var panel = null;
  var badge = null;
  var launcher = null;
  var peeking = false;
  var opened = false;
  var KEPT_MS = 30 * 86400000;
  // The panel over the whole screen. Asked for from inside the frame — the
  // button is in the chat's own header — and done here, because only the page
  // that holds the panel can size it.
  var full = false;

  function config() {
    return window.kolibriChat || {};
  }

  function post(message) {
    if (frame && frame.contentWindow) frame.contentWindow.postMessage(message, origin);
  }

  function giveToken() {
    var source = config().token;
    var answer;
    try {
      answer = typeof source === 'function' ? source() : source;
    } catch (error) {
      answer = null;
    }
    Promise.resolve(answer).then(
      function (token) { post({ type: 'kolibri-chat:token', token: typeof token === 'string' ? token.trim() : null }); },
      function () { post({ type: 'kolibri-chat:token', token: null }); }
    );
  }

  function setBadge(count) {
    if (!badge) return;
    badge.textContent = count > 9 ? '9+' : String(count);
    badge.hidden = !count;
  }

  // The open chat above everything the page has, in the browser's top layer.
  // Not by a higher z-index: a site's own corner button may sit on the highest
  // there is, and on a phone, where the chat is the whole screen, one did — a
  // feedback button on top of "send" (22 December 2026). Only while the chat is
  // open: the small preview nobody asked for stays under the site's dialogs. A
  // browser without it keeps the highest z-index, and the later of two wins.
  function raise(on) {
    if (typeof panel.showPopover !== 'function') return;
    try {
      if (!on) panel.removeAttribute('popover');
      // Asked first: a site may call `open()` on an open chat, and showing one
      // that is shown is an error in some browsers.
      else if (!panel.hasAttribute('popover')) {
        panel.setAttribute('popover', 'manual');
        panel.showPopover();
      }
    } catch (error) { panel.removeAttribute('popover'); }
  }

  // An answer nobody has seen: the same frame, small, beside the button. It is
  // drawn in there and not here, so that not a word of the conversation is ever
  // in the site's own page, where the site's other scripts could read it.
  function peek(on) {
    if (!panel || opened) return;
    var show = on && config().launcher !== false;
    if (show === peeking) return;
    peeking = show;
    panel.classList.toggle('peek', show);
    panel.hidden = !show;
    tellState();
  }

  // What this browser remembers for the site's next page: that a chat of
  // theirs is not finished. A date, in the site's own storage, and nothing else.
  function kept(on) {
    var key = 'kolibri-chat.' + config().widget;
    try {
      if (on === undefined) return Number(window.localStorage.getItem(key)) > Date.now() - KEPT_MS;
      if (on) window.localStorage.setItem(key, String(Date.now()));
      else window.localStorage.removeItem(key);
    } catch (error) { /* storage refused: the next page starts as a first one */ }
    return false;
  }

  // Whether the page is a dark one: what the site says, or the first background
  // that is not see-through, from the body up. Not the visitor's own setting —
  // a dark window on a white shop looked like somebody else's.
  function isDark() {
    var asked = config().theme;
    if (asked === 'dark' || asked === 'light') return asked === 'dark';
    var at = [document.body, document.documentElement];
    for (var i = 0; i < at.length; i++) {
      var part = at[i] && /rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+))?/.exec(window.getComputedStyle(at[i]).backgroundColor);
      if (part && (part[4] === undefined || Number(part[4]) > 0.5)) {
        return 0.2126 * part[1] + 0.7152 * part[2] + 0.0722 * part[3] < 110;
      }
    }
    return false;
  }

  // The frame for the widget the page asks for now. A site that changes pages
  // without reloading may ask for another one — its public chat on the front
  // page, the signed-in one behind the login — and the frame used to stay the
  // first one opened: a merchant who had only looked at the front page's chat
  // was then answered in the dashboard by the public one, without their
  // account and without the dashboard's names (23 December 2026). The old frame
  // goes, with what it had to say on the button; the button's own looks stay,
  // being read once when it is drawn.
  function load() {
    var widget = config().widget;
    if (frame && frameWidget !== widget) {
      if (frame.parentNode) frame.parentNode.removeChild(frame);
      frame = null;
      peeking = false;
      panel.classList.remove('peek', 'talk');
      setBadge(0);
    }
    if (frame) return;
    frame = document.createElement('iframe');
    frameWidget = widget;
    frame.src = origin + '/w/' + encodeURIComponent(widget) + '?theme=' + (isDark() ? 'dark' : 'light');
    frame.title = 'Chat';
    frame.allow = 'clipboard-write';
    panel.appendChild(frame);
  }

  function open() {
    if (!config().widget || !panel) return;
    load();
    opened = true;
    peeking = false;
    panel.classList.remove('peek');
    panel.hidden = false;
    raise(true);
    launcher.classList.add('open');
    launcher.setAttribute('aria-expanded', 'true');
    setBadge(0);
    // The keyboard goes with it. The window puts the cursor in its field, and
    // Firefox lets a frame do that only once the page has given it the focus.
    frame.focus();
    tellState();
  }

  // Shut from inside, or by the page behind the sheet: back to the button that opened it.
  function shut() {
    close();
    if (launcher) launcher.focus();
  }

  function close() {
    if (!panel) return;
    opened = false;
    raise(false);
    panel.hidden = true;
    launcher.classList.remove('open');
    launcher.setAttribute('aria-expanded', 'false');
    setFull(false);
  }

  // What the frame needs to know about its panel: shown or not, full or not,
  // and whether full screen means anything here — on a phone the panel already
  // is the whole screen, and a button that changed nothing would be noise.
  function tellState() {
    post({ type: 'kolibri-chat:visibility', open: opened, peek: peeking, full: full, canExpand: window.innerWidth > 480, canNavigate: canNavigate(), dark: isDark() });
  }

  // Whether the page lets the chat move it: said by the site, never assumed.
  function canNavigate() {
    var navigate = config().navigate;
    return typeof navigate === 'function' || navigate === true;
  }

  // A screen of this site the assistant linked, asked for from inside the
  // frame. A path on this origin and nothing else — no scheme, no other host,
  // no backslash a browser would read as a slash — whatever the frame says.
  function go(path) {
    var navigate = config().navigate;
    if (typeof path !== 'string' || !/^\/(?!\/)[^\s\\]*$/.test(path) || !canNavigate()) return;
    var target = new URL(path, window.location.origin);
    if (target.origin !== window.location.origin) return;
    // Out of the way of the screen the visitor was sent to: full screen ends,
    // and on a phone, where the panel is the whole screen, it closes.
    if (full) setFull(false);
    if (window.innerWidth <= 480) close();
    if (typeof navigate === 'function') {
      try { navigate(target.pathname + target.search + target.hash); } catch (error) { /* the site's own router */ }
    } else {
      window.location.assign(target.href);
    }
  }

  function setFull(on) {
    full = !!on && opened;
    if (panel) panel.classList.toggle('full', full);
    // The button would sit on top of the chat's own send button.
    if (launcher && config().launcher !== false) launcher.style.display = full ? 'none' : '';
    tellState();
  }

  window.addEventListener('message', function (event) {
    if (!frame || event.source !== frame.contentWindow || event.origin !== origin) return;
    var data = event.data || {};
    if (data.type === 'kolibri-chat:token-request') giveToken();
    else if (data.type === 'kolibri-chat:close') shut();
    else if (data.type === 'kolibri-chat:fullscreen') setFull(data.on);
    // The frame asks once it is listening: what is posted before then is lost,
    // and it would never learn it may go full screen.
    else if (data.type === 'kolibri-chat:hello') tellState();
    else if (data.type === 'kolibri-chat:unread') {
      setBadge(opened ? 0 : Number(data.count) || 0);
      peek(!!Number(data.count) && !!data.peek);
    } else if (data.type === 'kolibri-chat:open') open();
    // This answer is not shown again; the count stays, and so does the next one.
    else if (data.type === 'kolibri-chat:dismiss') { peek(false); launcher.focus(); }
    else if (data.type === 'kolibri-chat:remember') kept(!!data.on && !config().token);
    // On a phone a start page is a sheet over the site and a conversation is the
    // whole screen, where a keyboard leaves it room.
    else if (data.type === 'kolibri-chat:view') panel.classList.toggle('talk', !!data.talk);
    else if (data.type === 'kolibri-chat:navigate') go(data.path);
  });

  function glyph(path, size, name, filled) {
    return '<svg class="' + name + '" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + path + '"/>' +
      (filled ? '<path fill="currentColor" stroke="none" d="' + filled + '"/>' : '') + '</svg>';
  }

  function mount() {
    var options = config();
    // Its one word, in the three languages the window speaks.
    var name = /^fr/i.test(window.navigator.language || '') ? 'Discussion' : 'Chat';
    var left = options.position === 'left';
    var color = /^#[0-9a-f]{6}$/i.test(options.color || '') ? options.color : '#076171';
    // The glyph in black or white, whichever stands out more — the same choice
    // the window makes, so a pale site colour does not hide the button's icon.
    var light = 0.05;
    [1, 3, 5].forEach(function (at, i) {
      var c = parseInt(color.slice(at, at + 2), 16) / 255;
      light += [0.2126, 0.7152, 0.0722][i] * (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    });
    var ink = light / 0.05 > 1.05 / light ? '#000' : '#fff';
    var host = document.createElement('div');
    host.setAttribute('data-kolibri-chat', '');
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var side = left ? 'left' : 'right';
    root.innerHTML =
      '<style>' +
      ':host{all:initial}' +
      '*{box-sizing:border-box}' +
      '.launcher{position:fixed;bottom:20px;' + side + ':20px;z-index:2147483000;min-width:58px;height:58px;padding:0;border:0;border-radius:20px;' +
      'background:' + color + ';color:' + ink + ';cursor:pointer;box-shadow:0 10px 26px -8px rgba(15,20,25,.45);display:flex;align-items:center;justify-content:center;gap:10px;' +
      'font:600 16px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
      '.launcher:focus-visible{outline:3px solid ' + (isDark() ? '#fff' : '#17191c') + ';outline-offset:3px}' +
      '.launcher .word{padding-right:22px}.launcher.worded svg{margin-left:18px}' +
      '.launcher .shut,.launcher.open .talk{display:none}.launcher.open .shut{display:block}' +
      '.launcher.open.worded .word{display:none}.launcher.open.worded svg{margin:0}' +
      '.badge{position:absolute;top:-6px;' + (left ? 'left' : 'right') + ':-6px;min-width:22px;height:22px;padding:0 6px;border-radius:11px;' +
      'background:#17191c;color:#fff;box-shadow:0 0 0 2px #fff;font:600 12px/22px system-ui,sans-serif;text-align:center}' +
      '.launcher.open .badge{display:none}' +
      // `margin`, `border`, `padding` and the two free sides said outright: a
      // popover brings its own, and would be centred in a frame of its own.
      '.panel{position:fixed;top:auto;' + (left ? 'right' : 'left') + ':auto;bottom:92px;' + side + ':20px;z-index:2147483647;margin:0;border:0;padding:0;width:384px;height:650px;max-height:calc(100vh - 112px);' +
      'border-radius:20px;overflow:hidden;box-shadow:0 0 0 1px rgba(15,20,25,.07),0 24px 56px -16px rgba(15,20,25,.38);background:' + (isDark() ? '#12272c' : '#fff') + '}' +
      '.panel[hidden]{display:none}' +
      '.panel.full{inset:0;width:auto;height:auto;max-height:none;border-radius:0}' +
      '.panel.peek{z-index:2147483000;bottom:20px;' + side + ':90px;width:320px;max-width:calc(100vw - 110px);height:80px;border-radius:18px}' +
      '.shade{display:none}' +
      'iframe{border:0;width:100%;height:100%;display:block}' +
      // On a phone the panel comes up from the foot of the page: a sheet for the
      // start page, with the site still behind it, and the whole screen for a
      // conversation. The button would sit on the chat's own send button; the
      // chat's header closes it there, and so does the page behind the sheet.
      '@media (max-width:480px){.panel{left:0;right:0;bottom:0;width:auto;height:min(672px,90vh);height:min(672px,90dvh);max-height:none;border-radius:24px 24px 0 0}' +
      '.panel.talk,.panel.full{top:0;height:auto;border-radius:0}' +
      '.panel:not([hidden]):not(.peek)~.shade{display:block;position:fixed;inset:0;z-index:2147482999;background:rgba(12,18,20,.42)}' +
      '.panel:not([hidden]):not(.peek)~.launcher{display:none}' +
      '.panel.peek{top:auto;' + (left ? 'right' : 'left') + ':auto;' + side + ':16px;bottom:88px;width:320px;max-width:calc(100vw - 32px);height:80px;border-radius:18px}}' +
      '</style>' +
      '<div class="panel" hidden></div>' +
      '<div class="shade"></div>' +
      '<button class="launcher" type="button" aria-label="' + name + '" aria-expanded="false">' +
      // A kolibri in a speech bubble: the window signs with the same one (`faces.tsx`).
      glyph('M12 2.6c5.6 0 9.6 3.6 9.6 8.3s-4 8.3-9.6 8.3c-1 0-2-.1-2.9-.35L4.9 21.3l.7-4.1C3.6 15.7 2.4 13.5 2.4 10.9 2.4 6.2 6.4 2.6 12 2.6z', 31, 'talk',
        'M5.6 7.7l4.7.9c.6-.8 1.5-1.2 2.5-1.1.5-1.1 2.1-2.7 5-3.3.3 2.7-.9 5-2.7 6.2-.1 2.7-2 4.7-5.5 6 .9-1.4 1.2-2.7.9-4-.2-.9-.6-1.7-.7-2.5z') + glyph('m6 9.5 6 6 6-6', 27, 'shut') +
      '<span class="badge" hidden></span></button>';
    panel = root.querySelector('.panel');
    badge = root.querySelector('.badge');
    launcher = root.querySelector('.launcher');
    if (options.label) {
      var word = document.createElement('span');
      word.className = 'word';
      word.textContent = String(options.label).slice(0, 24);
      launcher.insertBefore(word, badge);
      launcher.classList.add('worded');
      // Its own words are its name then, for whoever asks for it by what it says.
      launcher.removeAttribute('aria-label');
    }
    root.querySelector('.shade').addEventListener('click', shut);
    if (options.launcher === false) launcher.style.display = 'none';
    launcher.addEventListener('click', function () {
      if (opened) close();
      else open();
    });
    document.body.appendChild(host);
    // Somebody of theirs has written and is not done: listen, and show nothing.
    if (options.widget && !options.token && kept()) load();
  }

  window.KolibriChat = {
    open: open,
    close: close,
    toggle: function () { if (opened) close(); else open(); },
  };

  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount);
})();

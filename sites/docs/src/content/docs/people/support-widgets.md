---
title: Chat widgets
description: One widget per audience — signed-in customers, prospects, end customers — each on its own sites, with one script tag.
sidebar:
  order: 6
---

*Settings → Widgets → New widget.* Owners and admins only: a widget decides who outside the
workspace may write in. [Support chat](/people/support/) has to be switched on first.

## The fields

| field | what it decides |
|---|---|
| Name | the window's title; the name in the inbox and in notifications |
| Project | who sees the conversations; where tasks made from them land |
| Who may write | **Signed-in visitors** — your site vouches for them · **Anyone** — nothing asked before they write |
| Allowed sites | the only sites that may show the widget |
| Greeting | the start page's heading, up to 60 characters — a longer one is read under it |
| Often asked | up to five questions the start page offers, one a line; pressing one sends it |
| When you are there | your hours, in your words — on the start page, and to a visitor who has to wait |
| Say who is here | see [below](#who-is-here) |
| Colour | the button, a tint behind the greeting, the visitor's own lines |
| Who is told | members notified of a new message; nobody ticked means owners and admins |
| Replies by email go to | a connected mailbox — see [below](#replies-by-email) |
| The assistant | see [The support assistant](/people/support-assistant/) |
| What it may know about a signed-in visitor | signed widgets: the `ctx` facts the assistant is given, one `key: Label` a line |
| Screens of your app | `Name: /path` a line — an answer's *Staff* becomes a link to that screen, where your page allows it (`navigate`) |
| What your app can do | see [below](#what-your-app-can-do) |
| Test questions | see [The support assistant](/people/support-assistant/#trying-it) |
| Live | off hides the window on every site, deletes nothing |

### Allowed sites

One per line.

| you type | allowed |
|---|---|
| `example.com` | `https://example.com` |
| `https://shop.example.com/cart` | `https://shop.example.com` |
| `*.example.com` | every subdomain of `example.com` — not `example.com` itself |
| `http://localhost:3000` | for development |
| `http://example.com`, `*.com`, `*.localhost` | dropped |

### Who is here

Off by default. Switched on, the start page tells anybody who opens the window:

- the first names of up to three people who have Kolibri open, of those the widget would tell;
- how long an answer usually takes — measured from the last 30 days, left out below five answers.

## Putting it on a site

*Copy snippet* on the widget's card. It carries the widget's id and colour.

```html
<script>
  window.kolibriChat = {
    widget: '<widget id>',
    color: '#e5383b',
  };
</script>
<script src="https://kolibri.example.com/widget.js" async></script>
```

| option | |
|---|---|
| `widget` | the widget's id — required |
| `token` | signed-in widgets: a token, or a function returning one — called on the first click, never before |
| `color` | the button's colour, `#rrggbb` |
| `label` | a word on the button, e.g. `'Questions?'` |
| `theme` | `'light'` or `'dark'` — left out, the window follows the page's own background |
| `position` | `'right'` (default) or `'left'` |
| `launcher` | `false` draws no button; open it with `window.KolibriChat.open()` |
| `navigate` | your router's push, or `true` to load the page — lets the chat open a screen of your app |
| `page`, `actions`, `field` | see [Help inside your own app](#help-inside-your-own-app) |

Before anybody clicks, the page asks Kolibri for `widget.js` and nothing else.

:::note[For your privacy notice]
Once a visitor has written, two things are kept in their browser: their chat session, on Kolibri's
address, for 30 days; and on yours one entry, `kolibri-chat.<widget id>`, holding a date. The second
lets the next page show an answer without a click. It goes when the chat is resolved. Signed-in
widgets do not set it. A site that shows cards beside the button (`KolibriChat.hint`) has one more entry per
card, `kolibri-chat.hint.<id>`, a date as well.
:::

## Help inside your own app

Your page knows which screen this is and what has just happened. It can say so.

| you want | you write |
|---|---|
| the assistant to know the screen | `page: { name: 'Marketing', questions: ['How do I start a campaign?'] }` in the options. The visitor sees *You are on: Marketing* and can take it out; the questions stand on the start page |
| the same after a change without a page load | `KolibriChat.page('Staff')` |
| "Help with this" beside a field | `data-kolibri-ask="What belongs in here?"` on any element |
| a button of your own | `KolibriChat.open({ ask: 'Why did I have fewer bookings?' })` |
| a link in an email or a help page | a page of your site ending in `#kolibri-ask=How%20do%20I%20cancel%3F` |
| one card when something has gone wrong | `KolibriChat.hint({ id: 'import', text: 'The import failed. Shall I help?', ask: 'My import fails' })` — once per `id` and browser |
| a field on your front page instead of the button | `field: { into: '#ask', questions: ['What does it cost?'] }`, with `launcher: false` |

A question your page brings is put in the field, and the visitor sends it. Only what they typed or pressed in
the field on your page is sent at once. `KolibriChat` is there once `widget.js` has loaded:
`window.KolibriChat?.page('Staff')` in code that may run before.

### What your app can do

The assistant can offer a button for something in your app. Two sides have to know it.

In the widget's settings, one a line, a `!` after the name where it saves at once:

```
campaign: Create a campaign (text: Message, channel: Channel)
rewards!: Switch on the reward card (points: Points per visit)
```

On your page, a function under each name:

```html
<script>
  window.kolibriChat = {
    widget: '<widget id>',
    actions: {
      campaign: ({ text, channel }) => openCampaignForm({ text, channel }),
      rewards: async ({ points }) => {
        const each = Number(points);
        if (!Number.isInteger(each) || each < 1 || each > 100) throw new Error('Points per visit go from 1 to 100.');
        return (await saveRewards(each)).ok;
      },
    },
  };
</script>
```

| | |
|---|---|
| Who does it | your page, in the visitor's browser and on their login — once they have pressed |
| What they see before | the action, every value, and *This is saved at once* where it does |
| It did not work | the function returns `false` or throws; the error's message is shown to the visitor |
| Reading data | not this way: an action gives nothing back to the assistant. Use the [facts in the token](/people/support-assistant/#what-it-knows-about-a-visitor) |

:::caution[Check the values like a form's]
They are what a model and a visitor wrote, always as text. Check them in the function or the form it opens,
and again on your server.
:::

## Signed-in visitors

Your site's server signs a short-lived token with the widget's **signing secret**
(*Show secret* on the card). Kolibri checks it and trusts the name and email in it.

| claim | |
|---|---|
| `sub` | your own user id — how a returning visitor finds their chats |
| `name` | shown in the inbox |
| `email` | where answers go when they have left |
| `ctx` | facts for the assistant, e.g. `{ "plan": "Pro" }` — only the fields the widget allows are kept; see [The support assistant](/people/support-assistant/#what-it-knows-about-a-visitor) |
| `exp` | required; at most a day ahead |

HS256 only. *New secret* stops every token signed with the old one at once. The secret is stored
sealed; restoring a backup without the instance's `.secret` file needs a *New secret*.

:::caution[Keep the secret on the server]
It signs tokens for anybody. Never put it in a page, a bundle or a URL.
:::

### Next.js

The token route, signed with [`jose`](https://github.com/panva/jose):

```ts
// app/api/support-chat-token/route.ts
import { SignJWT } from 'jose';
import { currentUser } from '@/lib/auth'; // your own session

const secret = new TextEncoder().encode(process.env.SUPPORT_CHAT_SECRET);

export async function GET() {
  const user = await currentUser();
  if (!user) return new Response('', { status: 401 });
  // `ctx`: facts the widget allows its assistant to see — leave it out if none.
  const token = await new SignJWT({ name: user.name, email: user.email, ctx: { plan: user.plan } })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setExpirationTime('1h')
    .sign(secret);
  return new Response(token);
}
```

The two tags, in a client component rendered on signed-in pages:

```tsx
'use client';
import Script from 'next/script';

export function SupportChat({ widget }: { widget: string }) {
  return (
    <>
      <Script id="kolibri-chat-config">{`window.kolibriChat = { widget: ${JSON.stringify(widget)}, token: () => fetch('/api/support-chat-token').then((r) => r.text()) };`}</Script>
      <Script src="https://kolibri.example.com/widget.js" strategy="afterInteractive" />
    </>
  );
}
```

## Anyone

No token, and no form: they write, and that is the conversation. Once they have to wait for a person,
the window asks where the answer should go; that address is marked *Unverified* in the inbox. A hidden
field turns form-filling programs away; the widget's routes are rate limited.

## Replies by email

Without it, the email that follows a visitor who left asks them to come back to the site.

With a mailbox connected under *Settings → Mailboxes* and named here:

- the email's reply address is that mailbox;
- answering it writes into the conversation, without the quoted email below;
- only from the address the conversation already has, and only with the tag in the subject.

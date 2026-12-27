/** A button that opens a menu of commands, with drawers for the lists that grow with a workspace. */
import {
  Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type FocusEvent as ReactFocusEvent, type PointerEvent, type ReactNode, type RefObject,
} from 'react';
import type { VariantProps } from 'class-variance-authority';
import { matchesTerms, parseTerms } from '@kolibri/shared';
import { useT } from '../../i18n/i18n';
import { buttonVariants, hasText } from './button';
import {
  Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger,
} from './menu';
import { exactFirst, isGroup, menuMatches, standingOn, stepFrom } from '../menu-search';
import { useNarrow } from '../narrow';
import { Input } from './field';
import { cn } from '../cn';
import { Icon } from './icon';

export interface MenuItem {
  id: string;
  label: ReactNode;
  hint?: string;
  /** What it does, under the word: for a choice between things whose names do not say. */
  about?: string;
  icon?: ReactNode;
  danger?: boolean;
  onSelect?: () => void;
  /** A heading above the row. For a handful of commands that belong together. */
  section?: string;
  /**
   * What is chosen now: the task's priority, a ticked label, the active view.
   *
   * It was a `hint: '✓'` — a glyph at caption size in the muted ink, at the
   * far end of the row from the word it was about. On a phone, where the menu
   * is a sheet across the whole width, that put most of the screen between the
   * mark and the word, and the pickers that never set it (priority, state)
   * looked no different from the ones that did. A field the row draws for
   * itself is drawn the same way at every call site.
   */
  selected?: boolean;
  /**
   * Leave the menu open after this row is chosen.
   *
   * For a row that ticks something in a list rather than doing something: a
   * filter of three people took three trips through the menu, because every
   * row closed it — the list behind changed after the first, and the menu
   * that would have taken the second was gone.
   */
  keepOpen?: boolean;
  /** There whatever is typed: the way on for somebody who does not find the name they are looking for. */
  always?: boolean;
}

/**
 * A drawer of rows, for a list that grows with the workspace.
 *
 * The distinction this makes is the whole point: a `section` is a heading over
 * a few commands that belong together, and a group is a *list* — labels,
 * projects, people, states — which is where menus got their length. The page's
 * own menu was 39 rows on a three-project demo, 1140px of it below the fold,
 * and what had scrolled away were the commands.
 *
 * A group is named by its caller rather than decided by a count, because a
 * count is a budget somebody spends: the question is not "is this list long
 * today" but "does this list grow with the workspace".
 */
export interface MenuGroup {
  id: string;
  /** The word on the row that opens the drawer. */
  label: string;
  icon?: ReactNode;
  /** Shown on that row — usually what is chosen now. */
  hint?: string;
  items: MenuItem[];
  /** A search box inside, for a drawer that can hold a hundred names. */
  search?: boolean;
  /** What the drawer says when it is empty. */
  empty?: string;
}

export type MenuEntry = MenuItem | MenuGroup;

/** Whether an entry is a drawer. The one place anything asks. */
export const isMenuGroup = (entry: MenuEntry): entry is MenuGroup => isGroup(entry);

/** What a row carries so that the box above it can stand on it. */
interface Standing {
  id: string;
  onFocus: () => void;
  onBlur: () => void;
  onClick: () => void;
  /** Radix's own mark for the row the keyboard is on, so there is one look for it. */
  'data-highlighted'?: '';
}

/** A letter somebody means to type, rather than a command. */
const isLetter = (event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): boolean =>
  event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;

/**
 * Whether this is a screen touched rather than pointed at — where giving a box
 * the focus slides a keyboard over half the list somebody opened to look at.
 */
const touched = (): boolean => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

/**
 * The focus, back in the box when it lands on the menu itself.
 *
 * Radix parks it there each time the pointer leaves a row — and a row is left
 * by a pointer that did not move at all, when typing changes how many rows
 * there are and the drawer shifts under it. The caret went mid-word, and with
 * it the rest of the word. `preventDefault` keeps Radix from going on to focus
 * the first row instead.
 */
function keepInBox(event: ReactFocusEvent<HTMLElement>, field: HTMLInputElement | null): void {
  if (event.target !== event.currentTarget || !field || touched()) return;
  event.preventDefault();
  field.focus({ preventScroll: true });
}

/**
 * A filter box and the rows it leaves, worked from the keyboard.
 *
 * The box used to let Enter and the arrows through to the menu, and the menu
 * did nothing with them: Radix moves between rows that hold the focus, and here
 * the box holds it. So "type a name, press Enter" — assigning, labelling,
 * linking, filing — did nothing at all, and somebody without a mouse could
 * narrow a list to the one right person and never choose her.
 *
 * The focus stays in the box and the highlight moves, the way the command
 * palette has always done it: `aria-activedescendant` names the row to a screen
 * reader, and the next letter goes where the last one went. Handing the focus
 * to the rows instead would have needed both — a highlight while typing, a
 * focus after an arrow — and a way back for every letter.
 *
 * A pointer still focuses the row it is over, because that is Radix's business
 * and the drawers depend on it. So the keys are read on the whole menu and not
 * on the box: whatever has the focus, a letter goes into the box, and an arrow
 * goes on from the row that is highlighted. Read on the way down
 * (`capture`), so what is dealt with here never reaches the menu's typeahead.
 */
function FilteredRows<E extends MenuEntry>({
  rows, query, onQuery, typed, empty, box, autoFocus, onBack, children,
}: {
  rows: readonly E[];
  query: string;
  onQuery: (next: string) => void;
  /** Whether the query says anything — a lone `-` does not. */
  typed: boolean;
  empty?: string;
  box: RefObject<HTMLInputElement | null>;
  autoFocus?: boolean;
  /** The step out of a drawer that replaced the menu; one beside it is closed by Radix. */
  onBack?: () => void;
  children: (row: E, standing: Standing) => ReactNode;
}) {
  const t = useT();
  const base = useId();
  const [at, setAt] = useState<string | null>(null);
  /** The text has done its work: the next letter starts another name. */
  const used = useRef(false);
  const index = standingOn(rows.map((row) => row.id), at, typed);
  const rowId = (position: number) => `${base}-${position}`;

  const onKey = (event: KeyboardEvent) => {
    const field = box.current;
    if (!field) return;
    const inBox = event.target === field;
    // An input method is still composing: Enter accepts its suggestion, and the
    // arrows walk its list rather than ours.
    if (event.isComposing) { if (inBox) event.stopPropagation(); return; }
    const take = () => { event.preventDefault(); event.stopPropagation(); };
    const back = (event.currentTarget as HTMLElement).querySelector<HTMLElement>('[data-menu-back]');
    const onBackRow = !!back && event.target === back;

    if (event.key === 'Escape' || event.key === 'Tab') return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      take();
      const by = event.key === 'ArrowDown' ? 1 : -1;
      if (onBackRow) { if (by === 1) field.focus(); return; }
      const next = stepFrom(index, by, rows.length);
      if (next < 0 && back && !typed) { setAt(null); back.focus(); return; }
      field.focus();
      setAt(rows[next]?.id ?? null);
      const target = next > 0 ? document.getElementById(rowId(next)) : field;
      target?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (event.key === 'Enter') {
      if (onBackRow) return;
      take();
      // Pressed rather than called, so a row does here exactly what it does
      // under a pointer: a command closes the menu, a drawer opens.
      if (index >= 0) document.getElementById(rowId(index))?.click();
      if (used.current) field.select();
      return;
    }
    if (!inBox) {
      if (event.key === 'Backspace' || (isLetter(event) && !(event.key === ' ' && !query))) {
        event.stopPropagation();
        field.focus();
        if (used.current) field.select();
      }
      return;
    }
    // From here on the box is being typed in, and its keys are its own — except
    // the two that mean "in" and "out" of a drawer, while there is no text for
    // a caret to move through.
    if (!query && event.key === 'ArrowLeft') { if (onBack) { take(); onBack(); } return; }
    if (!query && event.key === 'ArrowRight' && rows[index] && isGroup(rows[index])) {
      take();
      document.getElementById(rowId(index))?.click();
      return;
    }
    event.stopPropagation();
  };

  // Attached to the menu this box stands in. A drawer beside the menu is its
  // child in React and its neighbour in the document, so listening there is what
  // keeps a key pressed in the drawer out of the menu's box.
  useLayoutEffect(() => {
    const menu = box.current?.closest<HTMLElement>('[role=menu]');
    menu?.addEventListener('keydown', onKey, true);
    return () => menu?.removeEventListener('keydown', onKey, true);
  });

  return (
    <>
      <Input
        ref={box}
        className="mb-1 h-8 text-body"
        autoFocus={autoFocus}
        role="combobox"
        aria-expanded
        aria-autocomplete="list"
        aria-controls={base}
        aria-activedescendant={index >= 0 ? rowId(index) : undefined}
        placeholder={t('common.filterPlaceholder')}
        value={query}
        onChange={(event) => {
          used.current = false;
          setAt(null);
          onQuery(event.target.value);
          event.target.closest('[role=menu]')?.scrollTo({ top: 0 });
        }}
      />
      {rows.length === 0 && (
        <div className="px-2 py-2 text-label text-muted">{empty ?? t('common.nothingHere')}</div>
      )}
      <div role="group" id={base}>
        {rows.map((row, position) => children(row, {
          id: rowId(position),
          onFocus: () => setAt(row.id),
          // The highlight a focus brought goes with it. One the arrows brought
          // is not the row's to take: a list scrolling under a pointer that lies
          // still makes Radix move the focus too.
          onBlur: () => setAt((now) => (now === row.id ? null : now)),
          onClick: () => {
            setAt(row.id);
            used.current = !isGroup(row) && !!(row as MenuItem).keepOpen;
          },
          ...(position === index ? { 'data-highlighted': '' as const } : {}),
        }))}
      </div>
    </>
  );
}

/**
 * The rows inside a drawer, with the drawer's own search box.
 *
 * One body, two shapes around it. On a window wide enough the drawer stands
 * beside the menu (`MenuDrawer`); on a phone it replaces the menu's contents
 * in place, because beside does not exist there. What is *in* the drawer is
 * the same thing either way, so it is written once — the alternative was two
 * copies of a search box, and the one in the shape nobody tests is the one
 * that stops folding accents.
 *
 * Its query lives here rather than above, so closing a drawer clears it:
 * unmounting is the reset, and neither shape has to remember to do it.
 *
 * The box takes the focus as the drawer opens, or a name typed into a drawer
 * just clicked open went to the row behind it. Not on a screen that is touched
 * (`touched`); a real keyboard there still reaches the box, because every
 * letter does.
 */
function DrawerRows({ group, box, opened, onBack }: {
  group: MenuGroup;
  box: RefObject<HTMLInputElement | null>;
  /** Where the menu beside it keeps the box of the drawer that is open. */
  opened?: RefObject<HTMLInputElement | null>;
  onBack?: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [finger] = useState(touched);
  useEffect(() => {
    const field = box.current;
    if (!opened || !field) return;
    opened.current = field;
    /*
     * A frame later, and not `autoFocus`: the menu in front keeps the focus
     * inside itself, and it counts a drawer as inside only once the drawer has
     * been drawn. Taken with the first paint, the focus was handed straight
     * back. The tries are for a machine that needs more than one frame.
     */
    let tries = 10;
    let frame = 0;
    const take = () => {
      field.focus({ preventScroll: true });
      if (document.activeElement !== field && --tries) frame = requestAnimationFrame(take);
    };
    if (!finger) frame = requestAnimationFrame(take);
    return () => {
      cancelAnimationFrame(frame);
      // One drawer fades out while the next is already there, so the one leaving
      // clears the note only if it is still about itself.
      if (opened.current === field) opened.current = null;
    };
  }, [box, opened, finger]);
  const terms = useMemo(() => parseTerms(query), [query]);
  const rows = useMemo(
    () => (terms.length
      ? exactFirst(group.items.filter((item) => item.always || matchesTerms(`${typeof item.label === 'string' ? item.label : ''} ${item.hint ?? ''}`, terms)), query)
      : group.items),
    [group.items, terms, query],
  );
  if (!group.search) {
    return (
      <>
        {rows.length === 0 && (
          <div className="px-2 py-2 text-label text-muted">{group.empty ?? t('common.nothingHere')}</div>
        )}
        {rows.map((item) => <MenuItemRow key={item.id} item={item} />)}
      </>
    );
  }
  return (
    <FilteredRows
      rows={rows} query={query} onQuery={setQuery} typed={terms.length > 0}
      empty={group.empty} box={box} autoFocus={!finger && !opened} onBack={onBack}
    >
      {(item, standing) => <MenuItemRow key={item.id} item={item} standing={standing} />}
    </FilteredRows>
  );
}

/** What a drawer's row says, in either shape: its word, what is chosen, a chevron. */
const drawerFace = (group: MenuGroup) => (
  <>
    {group.icon}
    <span className="flex-1 min-w-0 truncate">{group.label}</span>
    {group.hint && <span className="text-caption text-muted truncate max-w-[9rem]">{group.hint}</span>}
    <Icon name="chevronRight" size={13} />
  </>
);

/**
 * A drawer that opens beside the menu. The shape for a window with room.
 *
 * While it stands open with a box in it, the row that opened it stops taking
 * the focus. Radix hands that row the focus for every pixel the pointer moves on
 * it and again when it is clicked, and the pointer is always still on it: the
 * box would have lost the focus to the hand that had just asked for it.
 */
function MenuDrawer({ group, standing, opened }: {
  group: MenuGroup;
  standing?: Standing;
  /** Where the menu keeps the box of the drawer that is open, for letters typed while the menu has the focus. */
  opened: RefObject<HTMLInputElement | null>;
}) {
  const box = useRef<HTMLInputElement>(null);
  const standingBox = (row: HTMLElement) => (row.dataset.state === 'open' ? box.current : null);
  return (
    <MenuSub>
      <MenuSubTrigger
        {...standing}
        data-drawer={group.id}
        onPointerMove={(event) => { if (standingBox(event.currentTarget)) event.preventDefault(); }}
        onClick={(event) => {
          standing?.onClick();
          const field = standingBox(event.currentTarget);
          if (field) { event.preventDefault(); field.focus(); }
        }}
      >
        {drawerFace(group)}
      </MenuSubTrigger>
      {/* Named by its row. Radix does that with an id of its own, which the one
          this row carries for the box has replaced. */}
      <MenuSubContent
        {...(standing ? { 'aria-labelledby': standing.id } : {})}
        onFocus={(event) => keepInBox(event, box.current)}
      >
        <DrawerRows group={group} box={box} opened={opened} />
      </MenuSubContent>
    </MenuSub>
  );
}

/**
 * A drawer that opens *into* the menu. The shape for a phone.
 *
 * `preventDefault` is the whole trick: a menu item closes the menu when it is
 * chosen, and this one is not a choice, it is a step further in.
 *
 * It carries the same `data-drawer` as the row that opens one sideways, so
 * `check:menus` opens both shapes with one selector — a check that could only
 * find the desktop shape is a check that would have gone on missing this.
 */
const MenuDrillRow = ({ group, standing, open }: { group: MenuGroup; standing?: Standing; open: () => void }) => (
  <MenuItem
    {...standing}
    data-drawer={group.id}
    onSelect={(event) => { event.preventDefault(); open(); }}
  >
    {drawerFace(group)}
  </MenuItem>
);

/**
 * One row, wherever it is standing.
 *
 * A chosen row says so three ways at once — a tint across the whole row, the
 * word in a heavier weight, and a check in the accent — because each alone is
 * easy to miss: a tint is close to the hover colour, a weight is subtle on a
 * short word, and a check at the end of a phone-wide sheet is far from what
 * it marks. Together they are the row you look at first.
 *
 * The check is named rather than written. It used to be a `✓` in the row's
 * text, which a screen reader reads as "check mark"; now the name is said
 * through `aria-label`, which joins the row's accessible name and stays out of
 * its `textContent` — the walkthrough matches rows by their text, anchored,
 * and a word added there would have quietly stopped it finding a chosen row.
 */
const MenuItemRow = ({ item, standing }: { item: MenuItem; standing?: Standing }) => {
  const t = useT();
  return (
    <MenuItem
      {...standing}
      danger={item.danger}
      data-selected={item.selected || undefined}
      // Under the pointer or the keyboard a chosen row keeps its tint and gains
      // a line around it, rather than trading the tint for the grey every other
      // row turns: the grey made the current value look unchosen for exactly as
      // long as somebody looked at it. The same tint, not a deeper one, because
      // the muted hint has been measured on this one (`/design`).
      className={item.selected
        ? 'bg-accent-soft font-semibold data-[highlighted]:bg-accent-soft data-[highlighted]:ring-1 data-[highlighted]:ring-inset data-[highlighted]:ring-accent/60'
        : undefined}
      onSelect={(event) => {
        if (item.keepOpen) event.preventDefault();
        item.onSelect?.();
      }}
    >
      {item.icon}
      {item.about
        ? (
          <span className="min-w-0 flex-1 py-1">
            <span className="block truncate">{item.label}</span>
            <span className="block max-w-96 whitespace-normal text-caption font-normal text-muted">{item.about}</span>
          </span>
        )
        : <span className="flex-1 min-w-0 truncate">{item.label}</span>}
      {item.hint && <span className="text-caption font-normal text-muted">{item.hint}</span>}
      {item.selected && (
        <span role="img" aria-label={t('common.selected')} className="inline-flex text-accent">
          <Icon name="check" size={16} />
        </span>
      )}
    </MenuItem>
  );
};

/**
 * A menu, anchored to the button that opens it.
 *
 * Same `items` array as before — the screens pass a list of `{ id, label,
 * icon, onSelect }` and nothing about that changes. Underneath it is now a real
 * menu: arrow keys and Home/End move through it, typing jumps to an item,
 * Escape closes and gives the button its focus back, and it flips above the
 * button when there is no room below instead of hanging off the window.
 *
 * The optional search box stays, because typeahead is not the same thing as
 * filtering when a list is forty people long. A menu with one is worked from it:
 * the first match is highlighted while somebody types, Enter chooses it, the
 * arrows walk the rows and back — see `FilteredRows`.
 *
 * `items` may now hold drawers as well as rows — see `MenuGroup`. A search
 * flattens them, so typing never requires knowing which drawer something was
 * filed in; `menuMatches` beside this is that rule, and is tested without a
 * browser.
 */
export function MenuButton({
  items, children, className, variant = 'ghost', size = 'default', title, label, search, disabled, empty, align = 'start',
}: {
  items: MenuEntry[];
  children: ReactNode;
  /** Extra classes. The look of the trigger comes from `variant` and `size`. */
  className?: string;
  variant?: VariantProps<typeof buttonVariants>['variant'];
  size?: VariantProps<typeof buttonVariants>['size'];
  title?: string;
  /**
   * Accessible name. An icon-only menu button otherwise announces as "button"
   * and nothing else, which is the whole of what a screen reader gets.
   */
  label?: string;
  search?: boolean;
  disabled?: boolean;
  empty?: string;
  /**
   * Which edge of the button the menu hangs from.
   *
   * `end` for a button whose words change while its menu is open and that
   * grows from its right edge — the filter button in a header is both. Hung
   * from the left, the menu jumped by the width of the count the first tick
   * added, and the drawer that tick was made in closed under the pointer.
   */
  align?: 'start' | 'end';
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  /**
   * The same reading of a search box the rest of the app does.
   *
   * It was `toLowerCase().includes()`, and the ten lists behind this one are
   * exactly where that hurts: they are people, labels, states and projects.
   * `jorg` did not find "Jörg Müller", and a colleague you can only reach by
   * spelling the umlaut is a picker half a German company types around. The
   * words also stand on their own now, so "muller jorg" finds him too.
   */
  const terms = useMemo(() => parseTerms(query), [query]);
  const filtered = useMemo(() => exactFirst(menuMatches(items, terms), query), [items, terms, query]);

  /*
   * On a phone a drawer opens into the menu rather than beside it, so the menu
   * has a *level*: either the entries it was given, or the rows of one drawer.
   * Held by id rather than by the group itself, because `items` is rebuilt on
   * every render by most callers and holding the object would pin a stale one.
   */
  const narrow = useNarrow();
  const [open, setOpen] = useState(false);
  const [drilled, setDrilled] = useState<string | null>(null);
  const level = drilled ? items.find((entry) => isGroup(entry) && entry.id === drilled) as MenuGroup | undefined : undefined;

  /*
   * Stepping in unmounts the row that was focused, and focus falls to
   * `<body>` — where arrow keys do nothing and Escape closes the page's
   * dialog instead of the menu. So the new level takes the focus itself:
   * the drawer's own box where it asked for it, else the way back; and on the
   * way out, the row that led in, which is where somebody left off.
   *
   * Found by the class rather than by an id of ours: Radix puts its own id on
   * the content and points the trigger's `aria-controls` at it, so an id
   * passed down here wins the spread and leaves that attribute naming an
   * element that does not exist — a menu a screen reader is told about and
   * cannot find. Only one sheet is ever open, so the class is enough.
   */
  const came = useRef<string | null>(null);
  useEffect(() => {
    const from = came.current;
    came.current = drilled;
    // A window dragged wide while a drawer is open: the drawer has somewhere
    // to go now, so the menu goes back to showing what it was asked to show.
    if (!narrow) { setDrilled(null); return; }
    const sheet = document.querySelector<HTMLElement>('.menu-sheet[data-state=open]');
    if (!sheet || (drilled && document.activeElement?.matches('.menu-sheet input'))) return;
    const rows = [...sheet.querySelectorAll<HTMLElement>('[role=menuitem]')];
    (rows.find((row) => !drilled && from && row.dataset.drawer === from) ?? rows[0])?.focus();
  }, [drilled, narrow]);

  const box = useRef<HTMLInputElement>(null);
  /** The box of whichever drawer stands open beside this menu. */
  const drawerBox = useRef<HTMLInputElement>(null);

  let lastSection: string | undefined;
  const draw = (entry: MenuEntry, standing?: Standing): ReactNode => {
    if (isGroup(entry)) {
      lastSection = undefined;
      return narrow
        ? <MenuDrillRow key={entry.id} group={entry} standing={standing} open={() => setDrilled(entry.id)} />
        : <MenuDrawer key={entry.id} group={entry} standing={standing} opened={drawerBox} />;
    }
    const header = entry.section && entry.section !== lastSection ? entry.section : null;
    lastSection = entry.section;
    return (
      <Fragment key={entry.id}>
        {header && <MenuLabel>{header}</MenuLabel>}
        <MenuItemRow item={entry} standing={standing} />
      </Fragment>
    );
  };
  return (
    <Menu open={open} onOpenChange={(next) => { setOpen(next); if (!next) { setQuery(''); setDrilled(null); } }}>
      <MenuTrigger asChild>
        <button
          className={cn(buttonVariants({ variant, size }), className)}
          title={title}
          // Only when the trigger has no words of its own. A label that
          // replaces visible text is a control voice-control users can see and
          // cannot say — see `hasText` in `ui/button.tsx`.
          aria-label={label ?? (hasText(children) ? undefined : title)}
          disabled={disabled}
          type="button"
          /*
           * A sheet opens when the finger is lifted, not when it lands.
           *
           * Radix opens on the press, which is right for a menu that hangs off
           * its button: the same press can go on to a row and be let go there.
           * A sheet comes up from the bottom edge, and a button that stands at
           * the bottom edge itself — every one on the selection bar — is under
           * it by the time the finger leaves. The tap that opened the menu then
           * landed on whichever row had come up beneath it, so touching
           * "Priority" set one and touching "Move to project" moved the lot,
           * with the menu never seen.
           */
          {...(narrow ? {
            onPointerDown: (event: PointerEvent) => event.preventDefault(),
            onClick: () => setOpen(true),
          } : {})}
        >
          {children}
        </button>
      </MenuTrigger>
      <MenuContent
        align={align} sheet={narrow}
        // A drawer without a box is left alone: the focus in this menu's box is
        // the focus outside that drawer, which closes it.
        onFocus={(event) => keepInBox(
          event,
          event.currentTarget.querySelector('[data-drawer][data-state=open]') ? drawerBox.current : box.current,
        )}
        onKeyDownCapture={(event) => {
          // A pointer on its way into an open drawer leaves the focus on this
          // menu, and what is typed then is meant for the box it is on its way
          // to. A key pressed in the drawer passes here as well — it is this
          // menu's child in React — and is none of this menu's business.
          const field = drawerBox.current;
          const target = event.target as HTMLElement;
          if (!field || !isLetter(event) || event.key === ' ' || target.matches('input')
            || target.closest('[role=menu]') !== event.currentTarget) return;
          event.stopPropagation();
          field.focus();
        }}
      >
        {level ? (
          <>
            {/* The way out, and the only thing on the level that says where you are. */}
            <MenuItem data-menu-back="" onSelect={(event) => { event.preventDefault(); setDrilled(null); }}>
              <Icon name="chevronLeft" size={13} />
              <span className="flex-1 min-w-0 truncate font-medium">{level.label}</span>
            </MenuItem>
            <MenuSeparator />
            <DrawerRows key={level.id} group={level} box={box} onBack={() => setDrilled(null)} />
          </>
        ) : search ? (
          <FilteredRows
            rows={filtered} query={query} onQuery={setQuery} typed={terms.length > 0}
            empty={empty} box={box} autoFocus
          >
            {draw}
          </FilteredRows>
        ) : (
          <>
            {filtered.length === 0 && (
              <div className="px-2 py-2 text-label text-muted">{empty ?? t('common.nothingHere')}</div>
            )}
            {filtered.map((entry) => draw(entry))}
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

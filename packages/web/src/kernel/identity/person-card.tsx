/**
 * Who a name is.
 *
 * A display name is whatever its owner typed into a box — "Luca", "elvirsin",
 * "Worker" — and a mention is whatever its author typed: `@Elvir`. Neither says
 * who is behind it, and the two do not even look alike. On the first real
 * workspace an audit read `@Richard @Elvir` beside a chip saying "elvirsin",
 * and nothing on the screen connected them.
 *
 * So every place a person is named answers the question the same way: hover
 * it, focus it, or tap it, and a card says the name, the address, the role in
 * this workspace and how to mention them. One component for the whole app,
 * listening for anything carrying `data-user` (or `data-users`, for a mention
 * several people answer to) — a markdown mention, a line's owner, a comment's
 * author, and every face `Avatar` draws — rather than a popover per place,
 * which would be fifty chances to forget one. The markdown is a string React does not own, which is the other
 * reason it is delegated.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { handleFor } from '@kolibri/shared';
import { useMe, useMembers, usePeople, useSession } from './session';
import { list, useQuery } from '../sync/store';
import { roleKey, useT } from '../i18n/i18n';
import { Avatar } from '../design-system/ui/avatar';
import { Popover, PopoverAnchor, PopoverContent } from '../design-system/ui/popover';

interface Shown {
  ids: string[];
  /** Where the name is on screen, for a card hung off it. */
  rect: DOMRect;
  /** Opened by a tap or a click: stays until dismissed, rather than until the pointer leaves. */
  pinned: boolean;
}

/** How long a pointer rests on a name before the card opens, and lingers before it closes. */
const OPEN_AFTER = 350;
const CLOSE_AFTER = 180;

/**
 * Where a name already says who it is, and a card would only cover it: a row
 * in a menu or a list of people to pick from (the assignee menu, the list of
 * who holds a line), and the card itself, which has a face in it.
 */
const CHOOSING = '[role=menu], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=listbox], [role=option], .person-card';

const named = (target: EventTarget | null): HTMLElement | null => {
  const element = target instanceof Element ? target.closest<HTMLElement>('[data-user], [data-users]') : null;
  return element && !element.closest(CHOOSING) ? element : null;
};

const idsOf = (element: HTMLElement): string[] =>
  (element.dataset.users ?? element.dataset.user ?? '').split(/\s+/).filter(Boolean);

/**
 * A press shows the card, except where the press already means something: a
 * line's owner on a page somebody may edit opens the list of who holds the
 * line (`.md-owners`), and a name inside a link or a button is that link.
 */
const pressShowsCard = (element: HTMLElement): boolean =>
  !element.closest('a, button') && !(element.classList.contains('md-assignee') && element.closest('.md-owners'));

export function PersonCards() {
  const [shown, setShown] = useState<Shown | null>(null);
  const timer = useRef<number>(0);
  const over = useRef<HTMLElement | null>(null);
  // Only accounts this device knows get a card: an id on a face that names
  // nobody here would open a card saying "someone", which is the question
  // rather than the answer.
  const people = usePeople();
  const known = useRef(people);
  known.current = people;

  const later = useCallback((then: () => void, wait: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(then, wait);
  }, []);
  const show = useCallback((element: HTMLElement, pinned: boolean) => {
    const ids = idsOf(element).filter((id) => known.current.has(id));
    if (ids.length) setShown({ ids, rect: element.getBoundingClientRect(), pinned });
  }, []);

  useEffect(() => {
    const enter = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const element = named(event.target);
      if (!element || element === over.current) return;
      over.current = element;
      later(() => show(element, false), OPEN_AFTER);
    };
    const leave = (event: PointerEvent) => {
      const element = named(event.target);
      if (!element || (event.relatedTarget instanceof Node && element.contains(event.relatedTarget))) return;
      over.current = null;
      later(() => setShown((now) => (now?.pinned ? now : null)), CLOSE_AFTER);
    };
    // Focus is how a keyboard hovers: at once, and gone with the focus.
    const focus = (event: FocusEvent) => {
      const element = named(event.target);
      if (element) {
        window.clearTimeout(timer.current);
        show(element, false);
      }
    };
    const blur = (event: FocusEvent) => {
      if (named(event.target)) setShown((now) => (now?.pinned ? now : null));
    };
    const press = (event: MouseEvent) => {
      const element = named(event.target);
      if (!element || !pressShowsCard(element)) return;
      window.clearTimeout(timer.current);
      show(element, true);
    };
    // A press anywhere but the card puts it away — before whatever the press
    // opens, a menu from an avatar's button included, so the two never stack.
    const down = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.person-card')) return;
      window.clearTimeout(timer.current);
      setShown(null);
    };
    // A card hung off a point on screen would float free of its name on a
    // scroll; closing is the honest answer.
    const scroll = () => setShown(null);
    document.addEventListener('pointerover', enter);
    document.addEventListener('pointerout', leave);
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', blur);
    document.addEventListener('click', press);
    document.addEventListener('pointerdown', down, true);
    window.addEventListener('scroll', scroll, true);
    return () => {
      window.clearTimeout(timer.current);
      document.removeEventListener('pointerover', enter);
      document.removeEventListener('pointerout', leave);
      document.removeEventListener('focusin', focus);
      document.removeEventListener('focusout', blur);
      document.removeEventListener('click', press);
      document.removeEventListener('pointerdown', down, true);
      window.removeEventListener('scroll', scroll, true);
    };
  }, [later, show]);

  if (!shown) return null;
  const { rect } = shown;
  return (
    <Popover open modal={false} onOpenChange={(open) => { if (!open) setShown(null); }}>
      <PopoverAnchor asChild>
        <span
          aria-hidden="true" className="person-card-anchor"
          style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
        />
      </PopoverAnchor>
      <PopoverContent
        className="person-card" side="bottom" align="start"
        // A card that took the focus would close the moment it opened: focus
        // leaving the name is what closes it.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onPointerEnter={() => window.clearTimeout(timer.current)}
        onPointerLeave={() => later(() => setShown((now) => (now?.pinned ? now : null)), CLOSE_AFTER)}
      >
        <PersonCard ids={shown.ids} />
      </PopoverContent>
    </Popover>
  );
}

/** The card itself: one person, or everybody a shared handle reaches. */
function PersonCard({ ids }: { ids: string[] }) {
  const t = useT();
  const me = useMe();
  const people = usePeople();
  const members = useMembers();
  const { workspaceId } = useSession();
  const roles = useQuery(
    () => new Map(list('member', (member) => member.workspace_id === workspaceId).map((member) => [member.user_id, member.role])),
    [workspaceId],
  );
  return (
    <div className="person-card-list">
      {ids.length > 1 && <p className="person-card-note">{t('person.several', { count: ids.length })}</p>}
      {ids.map((id) => {
        const user = people.get(id);
        const role = roles.get(id);
        // How to name them in a sentence — the handle that reaches exactly
        // them, which is what a mention a reader is about to write needs.
        const handle = user ? handleFor(user, members, { mention: true }) : null;
        return (
          <div className="person-card-row" key={id}>
            <Avatar user={user} size={34} />
            <div className="person-card-who">
              <strong>{user?.name || user?.email || t('common.someone')}{id === me && <span className="text-muted"> · {t('assign.me')}</span>}</strong>
              {user?.email && <span className="person-card-email">{user.email}</span>}
              <span className="person-card-meta">
                {role ? t(roleKey(role)) : t('person.notMember')}
                {handle && role && <> · {t('person.mentionAs', { handle: `@${handle}` })}</>}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Every top-level place in the app, in one list, and the five areas they are in.
 *
 * There were two navigations here — a sidebar on a desktop and a "More" screen
 * on a phone — and for a long time they were two hand-written lists of JSX.
 * Which is an arrangement that works right up until somebody adds a feature,
 * remembers one of them, and ships a screen that a phone cannot reach. It
 * happened twice: chat was desktop-only for a while, and budgets, the timesheet
 * and the infrastructure register were desktop-only from the day they landed.
 * The screens existed, the routes resolved, the feature switch was on — there
 * was simply no link to them on a phone.
 *
 * One list fixed that and left the next problem: it was twenty-two rows long.
 * On a laptop the first project began 954px down a column 900px tall, so the
 * thing most people open first was below the fold of the navigation. Every
 * place has an **area** now. The rail lists the five areas with their names,
 * the panel beside it lists one area's places, and a phone's bottom bar is the
 * same five — so neither surface decides what is in the app, and neither ever
 * shows more than eight rows of it.
 *
 * `reachable.test.ts` reads the router and asserts that every top-level route
 * is in this list, so the next feature cannot ship without a way to it.
 */
import type { WorkspaceFeatures } from '@kolibri/shared';
import type { IconName } from './ui/icon';
import type { TranslationKey } from '../i18n/i18n';

export type AreaId = 'today' | 'projects' | 'talk' | 'library' | 'business';

export interface Area {
  id: AreaId;
  icon: IconName;
  /** One word, short enough for a fifth of a phone: it stands under the icon. */
  label: TranslationKey;
}

/**
 * The areas, by the question that takes somebody there: what needs me, where
 * does the work stand, what are people saying, where is it written down, what
 * does it cost and is it up.
 */
export const AREAS: readonly Area[] = [
  { id: 'today', icon: 'sun', label: 'area.today' },
  { id: 'projects', icon: 'board', label: 'area.projects' },
  { id: 'talk', icon: 'talk', label: 'area.talk' },
  { id: 'library', icon: 'library', label: 'area.library' },
  { id: 'business', icon: 'business', label: 'area.business' },
];

export interface Destination {
  to: string;
  icon: IconName;
  label: TranslationKey;
  area: AreaId;
  /**
   * Shown only where the workspace has this switched on. A link to a feature
   * nobody here uses is the clutter the switches exist to prevent — and on a
   * phone, where the list is the whole navigation, it is worse than clutter.
   */
  feature?: keyof WorkspaceFeatures;
  /**
   * Shown only where there is more than one project. A portfolio of one is the
   * project again, which is a condition about data rather than about a switch.
   */
  several?: boolean;
}

export const DESTINATIONS: readonly Destination[] = [
  { to: '/', icon: 'mywork', label: 'nav.myWork', area: 'today' },
  // Beside one's own, because it is the same list with everybody in it.
  { to: '/work', icon: 'list', label: 'nav.allWork', area: 'today' },
  { to: '/inbox', icon: 'inbox', label: 'nav.inbox', area: 'today' },
  // What each person put on it, in their order: the one screen that answers
  // "what needs me" across every area at once.
  { to: '/dashboard', icon: 'dashboard', label: 'nav.dashboard', area: 'today' },

  { to: '/portfolio', icon: 'portfolio', label: 'nav.portfolio', area: 'projects', several: true },
  { to: '/planner', icon: 'planner', label: 'nav.planner', area: 'projects' },
  { to: '/timesheet', icon: 'timer', label: 'nav.timesheet', area: 'projects', feature: 'time' },
  { to: '/teams', icon: 'users', label: 'nav.teams', area: 'projects' },
  { to: '/testing', icon: 'flask', label: 'nav.testing', area: 'projects', feature: 'testing' },

  { to: '/chat', icon: 'chat', label: 'nav.chat', area: 'talk' },
  // With the conversations rather than the reports: a meeting is somewhere
  // people write together, every week, the way they do in chat.
  { to: '/meetings', icon: 'agenda', label: 'nav.meetings', area: 'talk', feature: 'meetings' },
  { to: '/decisions', icon: 'vote', label: 'nav.decisions', area: 'talk', feature: 'decisions' },
  { to: '/mail', icon: 'mail', label: 'nav.mail', area: 'talk', feature: 'mail' },
  // Beside mail: both are where people outside the workspace reach it.
  { to: '/support', icon: 'headset', label: 'nav.support', area: 'talk', feature: 'support' },

  { to: '/pages', icon: 'page', label: 'nav.pages', area: 'library' },
  // Beside the pages, because it answers the same question they do — "where is
  // the thing I need to do my work" — and because the whole point of it is to be
  // somewhere people already look, instead of a corner of the settings that
  // nobody visits and everybody works around.
  { to: '/secrets', icon: 'secret', label: 'nav.secrets', area: 'library', feature: 'secrets' },
  { to: '/guide', icon: 'help', label: 'nav.guide', area: 'library' },

  { to: '/budgets', icon: 'wallet', label: 'nav.budgets', area: 'business', feature: 'budget' },
  { to: '/kpis', icon: 'target', label: 'nav.kpis', area: 'business', feature: 'kpi' },
  { to: '/products', icon: 'product', label: 'nav.products', area: 'business', feature: 'products' },
  // Beside the catalogue and under its switch, because it is the catalogue read
  // from the other side — how ready each product is rather than what it earns.
  // Its own entry rather than a tab in there, because the people it is for are
  // the ones who never open a price list: delivery, and sales before a demo.
  { to: '/roadmap', icon: 'roadmap', label: 'nav.roadmap', area: 'business', feature: 'products' },
  { to: '/incidents', icon: 'incident', label: 'nav.incidents', area: 'business', feature: 'incidents' },
  { to: '/infrastructure', icon: 'server', label: 'nav.infrastructure', area: 'business', feature: 'infrastructure' },
];

/**
 * Narrow the list to what this workspace has.
 *
 * Takes the predicate and the count rather than calling the hooks itself, so
 * the list stays plain data that a test can read without a React tree around it.
 */
export const enabled = (
  destinations: readonly Destination[],
  has: (feature: keyof WorkspaceFeatures) => boolean,
  projects: number,
): Destination[] => destinations.filter((item) => (!item.feature || has(item.feature)) && (!item.several || projects > 1));

/** Routes that are inside an area without being one of its listed places. */
const INSIDE: { prefix: string; area: AreaId }[] = [
  { prefix: '/projects', area: 'projects' },
  { prefix: '/cycles', area: 'projects' },
  { prefix: '/modules', area: 'projects' },
];

const under = (pathname: string, prefix: string): boolean =>
  pathname === prefix || pathname.startsWith(`${prefix}/`);

/** The listed place a path is at or below: `/budgets/b1` is Budgets. */
export const placeOf = (pathname: string): Destination | undefined =>
  DESTINATIONS.find((item) => (item.to === '/' ? pathname === '/' : under(pathname, item.to)));

/**
 * The area a path is in, or nothing for the few that are in none — the
 * settings, the search. The shell keeps showing the last area there: a panel
 * that emptied itself because somebody changed their password would have to be
 * found again.
 */
export function areaOf(pathname: string): AreaId | undefined {
  const named = AREAS.find((area) => pathname === `/area/${area.id}`);
  return named?.id ?? placeOf(pathname)?.area ?? INSIDE.find((item) => under(pathname, item.prefix))?.area;
}

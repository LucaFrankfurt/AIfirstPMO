/**
 * Taking rules along: into a copy of their project, and out of a file.
 *
 * A rule is made of ids, and in the copy every one of them is somebody else.
 * The copy used to know two of the places they sit in, so a copied rule put
 * the first project's label on the second one's tasks; and one that filed no
 * template could not be written at all, which stopped the whole project from
 * being copied.
 *
 * Whoever copies a rule is whoever saved it, and it is asked what a rule of
 * theirs would be asked. What they may not have run, and what names something
 * that did not come along, arrives switched off and says why.
 */
import {
  bare, definitionOf, isMissing, nameKey, refsOf, remapRule, type RefKind, type Remap, type RuleDefinition, type RuleProblem,
} from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { HttpError } from '../../kernel/platform/http.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import { writeEntity } from '../../kernel/write-path/repo.ts';
import { settle } from './clock.ts';
import { lookFor, remember, TABLES } from './facts.ts';
import { guardDefinition } from './rules/automation.ts';
import { onWordOf } from './save.ts';

/** A rule that came along switched off, and what it misses. */
export interface LeftOff {
  rule: string;
  /** What kind of thing has no counterpart here; `rights` and `incomplete` where it is not a thing. */
  kind: RefKind | 'rights' | 'incomplete' | 'unreadable';
  name: string;
}

export interface Carrying {
  workspaceId: string;
  /** Whoever copies or imports: from here on these are their rules. */
  userId: string;
  /** The project they go into, or null for the whole workspace. */
  projectId: string | null;
  remap: Remap;
  /** What something is called that did not come along. Left out, it is looked up here. */
  nameOf?: (kind: RefKind, id: string) => string | undefined;
  /** Leave out a rule that is there already, by what it says or by its name: the same file, read into the same project again. */
  skipSame?: boolean;
}

export function carryRules(rows: readonly Record<string, unknown>[], into: Carrying): { ids: Map<string, string>; count: number; off: LeftOff[] } {
  const { workspaceId, userId, projectId } = into;
  const look = lookFor(workspaceId, userId);
  // Never the name of something its new owner may not open.
  const nameHere = (kind: RefKind, id: string): string | undefined => (look(kind, id)
    ? get<Row>(`SELECT name FROM ${TABLES[kind]} WHERE id = ?`, id)?.name as string | undefined : undefined);
  const ids = new Map<string, string>();
  const off: LeftOff[] = [];
  let count = 0;
  const there = into.skipSame ? thereAlready(rows, into) : null;

  for (const row of rows) {
    const name = String(row.name ?? '').slice(0, 120) || 'Rule';
    const from = definitionOf(row);
    if (!from) {
      off.push({ rule: name, kind: 'unreadable', name: '' });
      continue;
    }
    const { value, lost } = remapRule(from, into.remap);
    const known = there?.get(row);
    if (known) {
      if (row.id) ids.set(String(row.id), known);
      continue;
    }
    const called = (kind: RefKind, id: string): string => from.names?.[id] ?? (into.nameOf ?? nameHere)(kind, id) ?? '';
    const missing = lost[0] ? { kind: lost[0].kind, name: called(lost[0].kind, lost[0].id) } : refusal(into, value, called);
    const definition: RuleDefinition = { ...remember(value, projectId), names: namesFor(value, called, nameHere) };
    const enabled = Number(row.enabled ?? 1) && !missing ? 1 : 0;
    const id = uid();
    const written = writeEntity('automation', id, {
      workspace_id: workspaceId, project_id: projectId, name, enabled, definition, trigger_kind: 'definition',
      created_by: userId, saved_by: userId, saved_at: Date.now(),
      paused_reason: missing ? reasonOf(missing) : enabled ? null : row.paused_reason ?? null,
      sort_order: String(row.sort_order ?? 'V'),
    }, { workspaceId, actorId: userId, hlc: serverClock.now(), system: true }).row;
    onWordOf(id, workspaceId, userId);
    // The tasks that came along with it are old work, not work that has just become late.
    if (enabled) settle(written, definition.when);
    if (missing) off.push({ rule: name, ...missing });
    if (row.id) ids.set(String(row.id), id);
    count++;
  }
  return { ids, count, off };
}

/**
 * Which rule of the file each rule there is.
 *
 * By what it says, and what is left over by its name. Somebody who reads last
 * week's file to get a few tasks back has changed a word of a rule since, and
 * would have both, each telling everybody. The one that is there stays, as a
 * column or a view of that name does. One for one, so that two rules called
 * the same are two.
 */
function thereAlready(rows: readonly Record<string, unknown>[], { workspaceId, projectId, remap }: Carrying): Map<Record<string, unknown>, string> {
  const said = (definition: RuleDefinition | null): string => (definition ? JSON.stringify(bare(definition)) : '');
  const named = (row: Record<string, unknown>): string => nameKey(String(row.name ?? ''));
  const left = all<Row>(`SELECT * FROM automations WHERE workspace_id = ? AND project_id IS ? AND deleted_at IS NULL ORDER BY sort_order, created_at`, workspaceId, projectId)
    .map((row) => ({ id: String(row.id), says: said(definitionOf(row)), name: named(row) }));
  const found = new Map<Record<string, unknown>, string>();
  const read = rows.flatMap((row) => {
    const from = definitionOf(row);
    return from ? [{ row, says: said(remapRule(from, remap).value), name: named(row) }] : [];
  });
  for (const by of ['says', 'name'] as const) {
    for (const one of read) {
      const at = found.has(one.row) || !one[by] ? -1 : left.findIndex((known) => known[by] === one[by]);
      if (at >= 0) found.set(one.row, left.splice(at, 1)[0].id);
    }
  }
  return found;
}

/** As the row keeps it, and as the rules screen reads it. */
export const reasonOf = (missing: Omit<LeftOff, 'rule'>): string =>
  (missing.kind === 'rights' || missing.kind === 'incomplete' ? missing.kind : `gone:${missing.kind}:${missing.name}`);

/** What keeps this person from saving this rule here: the refusal, and the problems it names where it is about the rule. */
export function refused(workspaceId: string, projectId: string | null, userId: string, definition: RuleDefinition): { error: HttpError; problems: RuleProblem[] } | null {
  try {
    guardDefinition(workspaceId, projectId, userId, definition);
    return null;
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return { error, problems: ((error as { details?: { problems?: RuleProblem[] } }).details?.problems) ?? [] };
  }
}

/** Why this person could not have saved this rule here, or null where they could. */
function refusal(into: Carrying, definition: RuleDefinition, called: (kind: RefKind, id: string) => string): Omit<LeftOff, 'rule'> | null {
  const no = refused(into.workspaceId, into.projectId, into.userId, definition);
  if (!no) return null;
  const gone = no.problems.find(isMissing);
  if (gone) return { kind: gone.what as RefKind, name: called(gone.what as RefKind, String(gone.id)) };
  return { kind: !no.problems.length || no.problems.some((problem) => problem.code === 'admin') ? 'rights' : 'incomplete', name: '' };
}

/** What its columns and labels are called: here, or where it came from. */
function namesFor(definition: RuleDefinition, called: (kind: RefKind, id: string) => string, here: (kind: RefKind, id: string) => string | undefined): Record<string, string> {
  return Object.fromEntries(refsOf(definition).flatMap(({ kind, id }) => {
    if (kind !== 'state' && kind !== 'label') return [];
    const name = here(kind, id) ?? called(kind, id);
    return name ? [[id, name]] : [];
  }));
}

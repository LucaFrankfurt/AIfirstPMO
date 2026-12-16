/**
 * Somebody's dashboard, over MCP: which tiles they keep and how, and for each
 * the exact call that reads it here.
 *
 * A tile is drawn on a device from the mirror; this server does not compute
 * what it shows a second time, which would be an answer that could disagree
 * with the screen. It says what the person chose — or the workspace's default,
 * or the standard tiles, in that order — and for each tile the tool, the
 * arguments that carry what is set on it (a project, the order), and how many
 * of the answer's lines the tile shows (`DASHBOARD_TILES` in shared, the one
 * list both sides read). The tools sort with the same shared comparators the
 * tiles do, so the first lines of the answer are the tile's lines.
 */
import { DASHBOARD_TILES, DEFAULT_DASHBOARD_ROWS, dashboardId, dashboardTileSpec, readTileIds, readTileOptions } from '@kolibri/shared';
import { get, type Row } from '../../../kernel/platform/db/index.ts';
import { hasFeature } from '../../../kernel/platform/features.ts';
import { writeEntity } from '../../../kernel/write-path/repo.ts';
import { dashboardDefaultOf } from '../../../kernel/identity/dashboard.ts';
import { McpError, requireWrite, type ToolDef, workspaceOf, writeOpts } from '../kit.ts';

/** The tiles a workspace offers: the ones whose area is switched on. */
const offeredIn = (workspaceId: string) => DASHBOARD_TILES.filter((tile) => !tile.feature || hasFeature(workspaceId, tile.feature));

export const dashboardTools: ToolDef[] = [
  {
    name: 'get_dashboard',
    title: 'My dashboard',
    description:
      'The tiles on the caller\'s dashboard, in their order, with what is set on each (wide, rows, a project) and '
      + '`call`: the tool, the arguments and how many lines of its answer (`first`) make up exactly what the tile shows. '
      + 'Make that call to read a tile. `source` says whose arrangement it is: the caller\'s own, the workspace default '
      + 'an admin set, or the standard tiles. Also lists every tile the workspace offers.',
    readOnly: true,
    schema: { type: 'object', properties: { workspace_id: { type: 'string' } } },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      const offered = offeredIn(workspaceId);
      const own = get<Row>(`SELECT tiles, options FROM dashboards WHERE id = ? AND deleted_at IS NULL`, dashboardId(workspaceId, ctx.auth.userId));
      const fallback = dashboardDefaultOf(workspaceId);
      const source = own ? 'own' : fallback.tiles ? 'workspace_default' : 'standard';
      const ids = own ? readTileIds(own.tiles) ?? [] : fallback.tiles ?? offered.filter((tile) => tile.standard).map((tile) => tile.id);
      const options = own ? readTileOptions(own.options) : fallback.options;
      return {
        source,
        tiles: ids
          .map((id) => dashboardTileSpec(id))
          .filter((spec): spec is NonNullable<typeof spec> => !!spec && offered.includes(spec))
          .map((spec) => {
            const set = options[spec.id] ?? {};
            return {
              id: spec.id,
              options: set,
              answered_by: spec.answeredBy,
              call: { tool: spec.answeredBy, arguments: spec.ask(set), first: set.rows ?? DEFAULT_DASHBOARD_ROWS },
            };
          }),
        offered: offered.map((tile) => ({ id: tile.id, standard: tile.standard, by_project: !!tile.byProject, answered_by: tile.answeredBy })),
      };
    },
  },
  {
    name: 'set_dashboard',
    title: 'Arrange my dashboard',
    description:
      'Choose the tiles on the caller\'s own dashboard and their order, by id (see get_dashboard `offered`), and '
      + 'optionally what is set on each: `{ "<tile id>": { "wide": true, "rows": 3 | 6 | 12, "project": "<project id>" } }` '
      + '(project only on tiles that take one). It is the caller\'s alone and reaches only their devices.',
    schema: {
      type: 'object',
      required: ['tiles'],
      properties: {
        tiles: { type: 'array', items: { type: 'string' }, description: 'Tile ids, in the order they should be drawn' },
        options: { type: 'object', description: 'What is set on each tile, by id' },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const ids = readTileIds(args.tiles) ?? [];
      // Refused by name rather than stored: a tile id nobody draws is a
      // dashboard that silently shows less than the caller asked for.
      const unknown = ids.filter((id) => !dashboardTileSpec(id));
      if (unknown.length) {
        throw new McpError(`No such tile: ${unknown.join(', ')}. There are: ${DASHBOARD_TILES.map((tile) => tile.id).join(', ')}`);
      }
      const id = dashboardId(workspaceId, ctx.auth.userId);
      const { row } = writeEntity('dashboard', id, {
        workspace_id: workspaceId,
        tiles: ids,
        ...(args.options !== undefined ? { options: readTileOptions(args.options) } : {}),
      }, writeOpts(workspaceId, ctx));
      return { tiles: readTileIds(row.tiles) ?? [], options: readTileOptions(row.options) };
    },
  },
];

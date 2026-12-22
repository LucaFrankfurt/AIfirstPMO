/**
 * The small square in front of a project's name.
 *
 * The emoji somebody picked, if they picked one. A project without one used to
 * get a bullet, so a list of them was a column of identical dots beside a
 * column of colourful pictures; it gets its first letter on a tile of its own
 * colour now, which tells two projects apart at a glance and is there from the
 * moment the project is — nobody has to decorate it first.
 */
import { colorFor } from '../format';

export function ProjectMark({ project, size = 20 }: {
  project: { id: string; name: string; icon?: string | null };
  size?: number;
}) {
  const box = { width: size, height: size };
  if (project.icon) {
    return (
      <span className="grid flex-none place-items-center leading-none" style={{ ...box, fontSize: size * 0.78 }} aria-hidden="true">
        {project.icon}
      </span>
    );
  }
  return (
    <span
      className="grid flex-none place-items-center rounded-xs font-semibold text-white"
      style={{ ...box, fontSize: size * 0.55, background: colorFor(project.id) }}
      aria-hidden="true"
    >
      {[...project.name.trim()][0]?.toUpperCase() ?? '?'}
    </span>
  );
}

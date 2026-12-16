/**
 * Horizontal bars for a nominal breakdown — one hue, because length is the
 * encoding, and the number at the end of every bar, because there are few of
 * them and each is read.
 *
 * It lived beside the project insights and the portfolio imported it from
 * there; the roadmap's overview needed the same thing, and a third screen
 * reaching into `planning` for a bar is the cross-capability reach
 * `docs/modules.md` describes. It is furniture, like `Table` beside it — and
 * like every chart here it carries its numbers as text as well, because
 * colour and length are never the only way a figure is said.
 */
import { useT } from '../../i18n/i18n';
import { Table } from './table';

export interface Column {
  key: string;
  label: string;
  value: number;
}

export function Bars({ data, caption, valueLabel }: {
  data: Column[];
  caption: string;
  /** What the numbers count, for the table view's heading. Tasks, unless said. */
  valueLabel?: string;
}) {
  const t = useT();
  const max = Math.max(1, ...data.map((row) => row.value));
  const counted = valueLabel ?? t('insights.tasks');
  return (
    <figure className="chart">
      <div className="bars">
        {data.map((row) => (
          // The row's title is the hover: the label can be cut short beside a
          // long one, and the pointer is how somebody asks which it was.
          <div className="bar-row" key={row.key} title={`${row.label}: ${row.value}`}>
            <span className="bar-label truncate">{row.label}</span>
            <span className="bar-track">
              <span className="bar-fill" style={{ width: `${(row.value / max) * 100}%`, background: 'var(--chart-1)' }} />
            </span>
            <span className="bar-value">{row.value}</span>
          </div>
        ))}
      </div>
      <figcaption>{caption}</figcaption>
      <Table caption={t('insights.tableView')} head={[caption, counted]} rows={data.map((row) => [row.label, String(row.value)])} />
    </figure>
  );
}

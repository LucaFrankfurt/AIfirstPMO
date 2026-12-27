/** What the lists of work and the calendar do with a day. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { monthSpan, opensOn, shiftDay, today, weeksOf } from '../src/kernel/design-system/format.ts';

describe('a day, shifted', () => {
  it('walks forward without leaving the calendar', () => {
    assert.equal(shiftDay('2026-03-10', 7), '2026-03-17');
  });

  it('crosses a month, a year and a leap day', () => {
    assert.equal(shiftDay('2026-01-28', 7), '2026-02-04');
    assert.equal(shiftDay('2026-12-30', 7), '2027-01-06');
    assert.equal(shiftDay('2028-02-26', 7), '2028-03-04');
  });
});

describe('a month, drawn as weeks', () => {
  it('starts on the Monday the first falls in and ends with the week that holds the last', () => {
    const weeks = weeksOf('2026-12-22');
    assert.equal(weeks[0][0], '2026-11-30');
    assert.equal(weeks.at(-1)!.at(-1), '2027-01-03');
    assert.ok(weeks.every((week) => week.length === 7));
  });

  it('draws no week that holds none of the month', () => {
    // February 2027 starts on a Monday and is four weeks to the day.
    assert.equal(weeksOf('2027-02-10').length, 4);
    // May 2027 starts on a Saturday, which makes it six.
    assert.equal(weeksOf('2027-05-01').length, 6);
    for (let month = 1; month <= 12; month += 1) {
      const name = `2028-${String(month).padStart(2, '0')}`;
      for (const week of weeksOf(`${name}-15`)) {
        assert.ok(week.some((day) => day.startsWith(name)), `${name}: the week of ${week[0]} is another month's`);
      }
    }
  });

  it('opens on today where nothing is picked, however a form says so', () => {
    for (const none of ['', null, undefined]) {
      assert.ok(weeksOf(opensOn(none)).flat().includes(today()), `a field whose value is ${JSON.stringify(none)}`);
    }
    assert.equal(opensOn('2026-12-24'), '2026-12-24');
  });

  it('holds every day once, across a change of clocks too', () => {
    const days = weeksOf('2026-03-29').flat();
    assert.equal(new Set(days).size, days.length);
    assert.deepEqual(days, [...days].sort());
  });
});

describe('a run of months, named', () => {
  it('calls a whole year by its number', () => {
    assert.equal(monthSpan('2026-01', '2026-12'), '2026');
  });

  it('names both ends of anything else', () => {
    const across = monthSpan('2026-07', '2027-06');
    assert.match(across, /2026/);
    assert.match(across, /2027/);
    assert.notEqual(monthSpan('2026-02', '2026-12'), '2026');
  });
});

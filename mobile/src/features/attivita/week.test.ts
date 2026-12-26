import { describe, expect, it } from 'vitest';

import { isoDay, weekOf } from './week';

describe('weekOf', () => {
  it('parte dal lunedì e usa le lettere italiane', () => {
    const week = weekOf(new Date(2026, 11, 20));
    expect(week).toHaveLength(7);
    expect(week[0]?.letter).toBe('L');
    expect(week[6]?.letter).toBe('D');
    expect(week.some((day) => day.isToday && day.iso === isoDay(new Date(2026, 11, 20)))).toBe(
      true,
    );
  });
});

const LETTERS = ['L', 'M', 'M', 'G', 'V', 'S', 'D'] as const;

export type WeekDayView = {
  iso: string;
  letter: (typeof LETTERS)[number];
  day: number;
  isToday: boolean;
};

/** `YYYY-MM-DD` locale. */
export function isoDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function parseIsoDay(iso: string): Date {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(year, month - 1, day);
}

/** Lunedì–domenica della settimana di `today`. Solo presentazione del calendario. */
export function weekOf(today: Date): WeekDayView[] {
  const monday = new Date(today);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  const todayIso = isoDay(today);

  return LETTERS.map((letter, index) => {
    const date = new Date(monday);
    date.setDate(monday.getDate() + index);
    const iso = isoDay(date);
    return {
      iso,
      letter,
      day: date.getDate(),
      isToday: iso === todayIso,
    };
  });
}

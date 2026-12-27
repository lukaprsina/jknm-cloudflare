// Pinned zone, so server and client render the same date.
const long_date = new Intl.DateTimeFormat("sl-SI", {
  dateStyle: "long",
  timeZone: "Europe/Ljubljana",
});

/** A publish date as visitors read it, such as "1. januar 2026". */
export const format_date = (iso: string) => long_date.format(new Date(iso));

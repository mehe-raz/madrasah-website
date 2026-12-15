/**
 * "Today" and "this month" as the app's screens compute them: Bangladesh time,
 * ISO format (YYYY-MM-DD / YYYY-MM). The offline pre-download uses the SAME
 * values, so the data it stores is stored under the exact key a screen asks for.
 */
export function todayInDhaka(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
}

export function currentMonthInDhaka(now: Date = new Date()): string {
  return todayInDhaka(now).slice(0, 7);
}

/** Small Firestore-compatible timestamp value for legacy document callers. */
export class Timestamp {
  private constructor(private readonly value: Date) {}
  static now(): Timestamp { return new Timestamp(new Date()); }
  static fromDate(value: Date): Timestamp { return new Timestamp(new Date(value)); }
  static fromMillis(value: number): Timestamp { return new Timestamp(new Date(value)); }
  toDate(): Date { return new Date(this.value); }
  toMillis(): number { return this.value.getTime(); }
  toJSON(): string { return this.value.toISOString(); }
}

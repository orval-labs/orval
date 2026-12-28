export interface Money {
  cents: number;
}

export const encodeMoney = (value: Money) => String(value.cents);

export const encodeDate = (value: Date) => value.toISOString();

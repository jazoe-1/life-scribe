import { z } from 'zod';
export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const time = new Date(`${value}T12:00:00Z`);
    return !Number.isNaN(time.getTime()) && time.toISOString().slice(0, 10) === value;
  }, '日期无效');

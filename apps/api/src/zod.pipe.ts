import { BadRequestException, type PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { fieldLabel } from '@ee/contracts';

export class ZodPipe<T extends z.ZodType> implements PipeTransform<unknown, z.infer<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.infer<T> {
    const parsed = this.schema.safeParse(value);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Datos inválidos',
        details: parsed.error.issues.map((i) => {
          const where = fieldLabel(i.path);
          return { path: i.path.join('.'), message: where ? `${where}: ${i.message}` : i.message };
        }),
      });
    }
    return parsed.data;
  }
}

import { Body, Param, ParseUUIDPipe, Query, type PipeTransform } from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import { z } from 'zod';
import { Problem } from './errors';

class ZodPipe implements PipeTransform {
  constructor(private readonly schema: z.ZodType) {}
  transform(value: unknown) {
    const result = this.schema.safeParse(value ?? {});
    if (result.success) return result.data;
    const errors = result.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message }));
    const first = errors[0];
    throw new Problem(
      422,
      'invalid',
      first ? `${first.field ? `${first.field}: ` : ''}${first.message}` : 'Invalid input',
      { errors },
    );
  }
}

type SchemaObject = Exclude<
  NonNullable<Parameters<typeof ApiBody>[0] extends infer O ? (O extends { schema: infer S } ? S : never) : never>,
  undefined
>;
const jsonSchema = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { target: 'openapi-3.0', io: 'input', unrepresentable: 'any' }) as unknown as SchemaObject;

/** Validates the body against a shared schema and puts the same schema in the OpenAPI file. */
export const Input =
  (schema: z.ZodType): ParameterDecorator =>
  (target, key, index) => {
    Body(new ZodPipe(schema))(target, key, index);
    ApiBody({ schema: jsonSchema(schema) })(target, key!, Object.getOwnPropertyDescriptor(target, key!)!);
  };

export const Filters =
  (schema: z.ZodObject): ParameterDecorator =>
  (target, key, index) => {
    Query(new ZodPipe(schema))(target, key, index);
    for (const [name, field] of Object.entries(schema.shape))
      ApiQuery({ name, required: false, schema: jsonSchema(field as z.ZodType) as never })(
        target,
        key!,
        Object.getOwnPropertyDescriptor(target, key!)!,
      );
  };

export const Id = (name = 'id'): ParameterDecorator =>
  Param(name, new ParseUUIDPipe({ exceptionFactory: () => new Problem(404, 'not_found', 'Not found') }));

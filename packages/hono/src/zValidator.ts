// based on https://github.com/honojs/middleware/blob/main/packages/zod-validator/src/index.ts
import { zValidator as zValidatorBase } from '@hono/zod-validator'
import type { Context, Env, Input, MiddlewareHandler, TypedResponse, ValidationTargets } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { validator as honoValidator } from 'hono/validator'
import type * as v3 from 'zod/v3'
import type { ZodSafeParseResult as ZodSafeParseResult$1 } from 'zod/v4'
import type * as v4 from 'zod/v4/core'

type Awaitable<T> = T | Promise<T>
type HasUndefined<T> = undefined extends T ? true : false
type MaybeOptional<T, Optional extends boolean> = true extends Optional ? T | undefined : T

type ZodSchema = v3.ZodType | v4.$ZodType
type ZodError<T extends ZodSchema> = T extends v4.$ZodType ? v4.$ZodError<v4.output<T>> : v3.ZodError
type ZodSafeParseResult<T, T2, T3 extends ZodSchema> = T3 extends v4.$ZodType ? ZodSafeParseResult$1<T> : v3.SafeParseReturnType<T, T2>
type zInput<T> = T extends v3.ZodType ? v3.input<T> : T extends v4.$ZodType ? v4.input<T> : never
type zOutput<T> = T extends v3.ZodType ? v3.output<T> : T extends v4.$ZodType ? v4.output<T> : never
type zInfer<T> = T extends v3.ZodType ? v3.infer<T> : T extends v4.$ZodType ? v4.infer<T> : never
type Hook<T, E extends Env, P extends string, Target extends keyof ValidationTargetsWithResponse = keyof ValidationTargetsWithResponse, O = {}, Schema extends ZodSchema = any> = (result: ({
  success: true
  data: T
} | {
  success: false
  error: ZodError<Schema>
  data: T
}) & {
  target: Target
}, c: Context<E, P>) => Awaitable<Response | void | TypedResponse<O>>

type ValidationTargetsWithResponse = ValidationTargets & { response: any }

type ZValidatorOptions<Optional extends boolean = boolean> = {
  optional?: Optional
}

type ZValidatorInput<
  Target extends keyof ValidationTargetsWithResponse,
  In,
  Out
> = {
  in: HasUndefined<In> extends true
    ? {
      [K in Target]?: In extends ValidationTargetsWithResponse[K]
        ? In
        : {
          [K2 in keyof Exclude<In, undefined>]?: Exclude<In, undefined>[K2] extends ValidationTargetsWithResponse[K][K2]
            ? Exclude<In, undefined>[K2]
            : ValidationTargetsWithResponse[K][K2]
        }
    }
    : {
      [K in Target]: In extends ValidationTargetsWithResponse[K]
        ? In
        : {
          [K2 in keyof In]: In[K2] extends ValidationTargetsWithResponse[K][K2]
            ? In[K2]
            : ValidationTargetsWithResponse[K][K2]
        }
    }
  out: { [K in Target]: Out }
}

const JSON_SUBTYPE_MEDIA_TYPE_REGEX = /^application\/[a-z0-9!#$&^_.+-]+\+json$/i

const isJsonContentType = (contentType: string | undefined): boolean => {
  if (!contentType) {
    return false
  }
  const semicolonIdx = contentType.indexOf(';')
  const mediaType = (
    semicolonIdx === -1 ? contentType : contentType.slice(0, semicolonIdx)
  ).trim().toLowerCase()
  return (
    mediaType === 'application/json' ||
    JSON_SUBTYPE_MEDIA_TYPE_REGEX.test(mediaType)
  )
}

const getHeaderSchemaShape = (
  schema: unknown,
  seen = new Set<unknown>(),
): Record<string, unknown> | undefined => {
  if (!schema || typeof schema !== 'object' || seen.has(schema)) {
    return undefined
  }
  seen.add(schema)
  const obj = schema as Record<string, unknown>
  if ('shape' in obj && obj.shape && typeof obj.shape === 'object') {
    return obj.shape as Record<string, unknown>
  }
  const def = (obj._def ?? (obj._zod as Record<string, unknown> | undefined)?.def) as
    | Record<string, unknown>
    | undefined
  if (def?.shape && typeof def.shape === 'object') {
    return def.shape as Record<string, unknown>
  }
  const candidates = [
    obj.in,
    obj.out,
    def?.schema,
    def?.type,
    def?.innerType,
    def?.in,
    def?.out,
  ]
  for (const candidate of candidates) {
    const found = getHeaderSchemaShape(candidate, seen)
    if (found) {
      return found
    }
  }
  return undefined
}

const resolveHookResponse = (hookResult: unknown): Response | undefined => {
  if (typeof hookResult === 'object' && hookResult != null) {
    if (hookResult instanceof Response) {
      return hookResult
    }
    if ('response' in hookResult && hookResult.response instanceof Response) {
      return hookResult.response
    }
  }
  return undefined
}

/**
 * zValidator wraps `zValidator` from `@hono/zod-validator` and extends it to support response validation,
 * case-insensitive header matching across wrapped Zod schemas, and optional JSON request bodies.
 */
export function zValidator<
  T extends ZodSchema,
  E extends Env,
  P extends string,
  Optional extends boolean = false,
  In = MaybeOptional<zInput<T>, Optional>,
  Out = MaybeOptional<zOutput<T>, Optional>,
  I extends Input = ZValidatorInput<'json', In, Out>,
  V extends I = I
>(
  target: 'json',
  schema: T,
  options: ZValidatorOptions<Optional>
): MiddlewareHandler<E, P, V>
export function zValidator<
  T extends ZodSchema,
  E extends Env,
  P extends string,
  Optional extends boolean = false,
  In = MaybeOptional<zInput<T>, Optional>,
  Out = MaybeOptional<zOutput<T>, Optional>,
  I extends Input = ZValidatorInput<'json', In, Out>,
  V extends I = I,
  InferredValue = MaybeOptional<zInfer<T>, Optional>
>(
  target: 'json',
  schema: T,
  hook: Hook<InferredValue, E, P, 'json', {}, T> | undefined,
  options: ZValidatorOptions<Optional>
): MiddlewareHandler<E, P, V>
export function zValidator<
  T extends ZodSchema,
  Target extends keyof ValidationTargetsWithResponse,
  E extends Env,
  P extends string,
  In = zInput<T>,
  Out = zOutput<T>,
  I extends Input = ZValidatorInput<Target, In, Out>,
  V extends I = I,
  InferredValue = zInfer<T>
>(
  target: Target,
  schema: T,
  hook?: Hook<InferredValue, E, P, Target, {}, T>
): MiddlewareHandler<E, P, V>
export function zValidator<
  T extends ZodSchema,
  Target extends keyof ValidationTargetsWithResponse,
  E extends Env,
  P extends string,
  In = zInput<T>,
  Out = zOutput<T>,
  I extends Input = ZValidatorInput<Target, In, Out>,
  V extends I = I,
  InferredValue = zInfer<T>
>(
  target: Target,
  schema: T,
  hookOrOptions?:
    | Hook<InferredValue, E, P, Target, {}, T>
    | ZValidatorOptions,
  maybeOptions?: ZValidatorOptions
): MiddlewareHandler<E, P, V> {
  const isOptionsArg = typeof hookOrOptions === 'object' && hookOrOptions !== null
  const hook = typeof hookOrOptions === 'function' ? hookOrOptions : undefined
  const options = isOptionsArg ? hookOrOptions : maybeOptions

  if (target === 'header') {
    const shape = getHeaderSchemaShape(schema)
    const keyMap = shape
      ? new Map(Object.keys(shape).map((key) => [key.toLowerCase(), key]))
      : undefined
    const validator = honoValidator('header', async (value, c) => {
      const headerValue = keyMap
        ? Object.fromEntries(
            Object.entries(value).map(([key, val]) => [
              keyMap.get(key.toLowerCase()) ?? key,
              val,
            ]),
          )
        : value
      const result = await (schema as v3.ZodType).safeParseAsync(headerValue) as ZodSafeParseResult<InferredValue, Out, T>

      if (hook) {
        const hookResponse = resolveHookResponse(
          await hook(
            {
              data: headerValue as InferredValue,
              ...result,
              target,
            } as Parameters<typeof hook>[0],
            c as unknown as Context<E, P>,
          ),
        )
        if (hookResponse) {
          return hookResponse
        }
      }

      if (!result.success) {
        return c.json(result, 400)
      }

      return result.data
    })

    return (c, next) =>
      validator(
        c as unknown as Context<Env, string>,
        next,
      ) as ReturnType<MiddlewareHandler<E, P, V>>
  }

  if (target === 'json' && options?.optional) {
    return async (c, next) => {
      let buffer: ArrayBuffer
      try {
        buffer = await c.req.arrayBuffer()
      } catch {
        const message = 'Malformed JSON in request body'
        throw new HTTPException(400, { message })
      }
      if (buffer.byteLength === 0) {
        if (hook) {
          const hookResponse = resolveHookResponse(
            await hook(
              {
                target,
                success: true,
                data: undefined as InferredValue,
              } as Parameters<typeof hook>[0],
              c,
            ),
          )
          if (hookResponse) {
            return hookResponse
          }
        }
        c.req.addValidatedData('json', undefined as never)
        return await next()
      }

      const contentType = c.req.header('Content-Type')
      let value: unknown = {}
      if (isJsonContentType(contentType)) {
        try {
          value = JSON.parse(new TextDecoder().decode(buffer))
        } catch {
          const message = 'Malformed JSON in request body'
          throw new HTTPException(400, { message })
        }
      }

      const result = await (schema as v3.ZodType).safeParseAsync(value) as ZodSafeParseResult<InferredValue, Out, T>

      if (hook) {
        const hookResponse = resolveHookResponse(
          await hook(
            {
              data: value as InferredValue,
              ...result,
              target,
            } as Parameters<typeof hook>[0],
            c,
          ),
        )
        if (hookResponse) {
          return hookResponse
        }
      }

      if (!result.success) {
        return c.json(result, 400)
      }

      c.req.addValidatedData('json', result.data as never)
      return await next()
    }
  }

  if (target !== 'response') {
    const baseTarget = target as keyof ValidationTargets
    const baseHook = hook
      ? (
          result: Parameters<
            Hook<zInfer<T>, Env, string, keyof ValidationTargets, {}, T>
          >[0],
          ctx: Context<Env, string>,
        ) =>
          hook(
            { ...result, target } as Parameters<typeof hook>[0],
            ctx as unknown as Context<E, P>,
          )
      : undefined
    const validator = baseHook
      ? zValidatorBase(baseTarget, schema, baseHook)
      : zValidatorBase(baseTarget, schema)

    return (c, next) =>
      validator(
        c as unknown as Context<Env, string>,
        next,
      ) as ReturnType<MiddlewareHandler<E, P, V>>
  }

  return async (c, next) => {
    await next()

    if (
      c.res.status !== 200 ||
      !c.res.headers.get('Content-Type')?.includes('application/json')
    ) {
      return
    }

    let value: unknown
    try {
      value = await c.res.json()
    } catch {
      const message = 'Malformed JSON in response'
      c.res = new Response(message, { status: 400 })

      return
    }

    const { success, data, error } = await (schema as v3.ZodType).safeParseAsync(value) as ZodSafeParseResult<InferredValue, Out, T>

    if (hook) {
      const hookResponse = resolveHookResponse(
        await hook(
          {
            target,
            success,
            data: data as InferredValue,
            error: error as ZodError<T>,
          },
          c,
        ),
      )

      if (hookResponse) {
        c.res = new Response(hookResponse.body, hookResponse)
        return
      }
    }

    if (!success) {
      c.res = new Response(JSON.stringify({ success, data, error }), {
        status: 400,
        headers: {
          'Content-Type': 'application/json'
        }
      })
    } else {
      c.res = new Response(JSON.stringify(data), c.res)
    }
  }
}

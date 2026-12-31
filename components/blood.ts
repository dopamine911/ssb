import { execFileSync } from "child_process";
import * as aws from "@pulumi/aws";
import { ComponentResourceOptions, CustomResourceOptions, Output, Resource, output } from "@pulumi/pulumi";
import { Component, Transform, transform } from "./component";
import { VisibleError } from "./error";

/**
 * Runs components written in Blood. ssb describes what a component does as an expression, and this
 * carries it out. Nothing here knows any particular component.
 *
 * An expression is plain JSON, except for objects with one of these keys:
 *   $get   a value by path, from `of` or else from the scope
 *   $method calls a method without arguments on `of`
 *   $call  asks ssb again, with the value of `on` once that is known
 *   $new   creates a resource or component, and keeps it in the scope as `as`
 *   $read  looks up an existing resource by its `id`
 *   $use   calls one of SST's own helpers
 *   $merge objects, the last one winning
 *   $once  fails with `error` the second time
 */
type Scope = Record<string, unknown>;
type Expression = null | string | number | boolean | Expression[] | { [key: string]: Expression };
type Constructor = {
  new (name: string, args: object, opts?: CustomResourceOptions): Resource;
  get(name: string, id: unknown, state?: undefined, opts?: CustomResourceOptions): Resource;
};

const components = new Map<string, Constructor>();
const helpers = new Map<string, (...args: never[]) => unknown>();

/** Lets expressions create `type`, which avoids importing every component here. */
export function registerComponent(type: string, component: unknown) {
  (component as { __pulumiType: string }).__pulumiType = type;
  components.set(type, component as Constructor);
}

/** Lets expressions call `helper`, for parts of SST that are still TypeScript. */
export function registerHelper(name: string, helper: (...args: never[]) => unknown) {
  helpers.set(name, helper);
}

/** Something registered here, or part of Pulumi's AWS package, like "aws.sqs.Queue". */
function find(name: string): unknown {
  const found = components.get(name) ?? helpers.get(name) ?? get(name.split("."), { aws });
  if (!found) throw new Error(`ssb asked for ${name}, which does not exist`);
  return found;
}

/** What ssb may see before deploying: the shape of `value`, with anything it can't read marked. */
function shape(value: unknown): unknown {
  if (typeof value === "function" || Output.isInstance(value) || Resource.isInstance(value) || value instanceof Promise)
    return { $live: true };
  if (Array.isArray(value)) return value.map(shape);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v)]));
  return value;
}

/** Asks ssb. Constructors can't wait, so this blocks; ssb answers in a few milliseconds. */
function ask(method: string, input: unknown): Expression {
  try {
    const answer = execFileSync(process.env.SSB_BINARY!, ["component", method], {
      input: JSON.stringify(input ?? null),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    });
    return JSON.parse(answer);
  } catch (error) {
    const said = (error as { stderr?: string }).stderr?.trim();
    throw said ? new VisibleError(said) : error;
  }
}

function get(path: string[], from: unknown): unknown {
  let value = from;
  for (const key of path) {
    if (value === undefined || value === null) return undefined;
    value = Output.isInstance(value)
      ? value.apply((v) => (v as Scope | undefined)?.[key])
      : (value as Scope)[key];
  }
  return value;
}

function evaluate(e: Expression, scope: Scope): unknown {
  if (Array.isArray(e)) return e.map((item) => evaluate(item, scope));
  if (e === null || typeof e !== "object") return e;
  if ("$get" in e) return get(e.$get as string[], "of" in e ? evaluate(e.of, scope) : scope);
  if ("$method" in e)
    return output(evaluate(e.of, scope) as object).apply((v) => (v as unknown as Record<string, () => object>)[e.$method as string]());
  if ("$call" in e) return output(evaluate(e.on, scope) as object).apply((v) => evaluate(ask(e.$call as string, v), scope) as object);
  if ("$merge" in e) return Object.assign({}, ...(evaluate(e.$merge, scope) as object[]));
  if ("$use" in e) return keep(e, scope, (find(e.$use as string) as (...args: unknown[]) => unknown)(...(evaluate(e.args, scope) as unknown[])));
  if ("$once" in e) {
    const done = scope.done as Set<string>;
    if (done.has(e.$once as string)) throw new VisibleError(e.error as string);
    done.add(e.$once as string);
    return evaluate(e.then, scope);
  }
  if ("$read" in e) {
    const opts = evaluate(e.opts ?? {}, scope) as CustomResourceOptions;
    return keep(e, scope, (find(e.$read as string) as Constructor).get(e.name as string, evaluate(e.id, scope), undefined, opts));
  }
  if ("$new" in e) {
    const args = evaluate(e.args, scope) as object;
    const opts = evaluate(e.opts ?? {}, scope) as CustomResourceOptions;
    const change = e.transform ? (get(e.transform as string[], scope) as Transform<object> | undefined) : undefined;
    return keep(e, scope, new (find(e.$new as string) as Constructor)(...transform(change, e.name as string, args, opts)));
  }
  return Object.fromEntries(Object.entries(e).map(([key, value]) => [key, evaluate(value, scope)]));
}

function keep(e: { [key: string]: Expression }, scope: Scope, value: unknown) {
  if (e.as) scope[e.as as string] = value;
  return value;
}

/** Runs `method` of a component without an instance of it. */
export function runInBlood<T>(method: string, given: Scope): T {
  return evaluate(ask(method, { given: shape(given) }), { given }) as T;
}

/** A component whose constructor and members are written in Blood. */
export class BloodComponent extends Component {
  private readonly scope: Scope;
  private readonly bloodType: string;

  constructor(type: string, name: string, args: object, opts: ComponentResourceOptions = {}) {
    super(type, name, args as Record<string, unknown>, opts);
    this.bloodType = type;
    this.scope = { self: this, name, args, opts, done: new Set<string>() };
    evaluate(ask(`${type}.new`, shape({ name, args })), this.scope);
  }

  /** Runs a member. `given` is in its scope under its own names, beside the constructor's. */
  protected run<T>(member: string, given: Scope = {}): T {
    const input = shape({ name: this.scope.name, args: this.scope.args, given });
    return evaluate(ask(`${this.bloodType}.${member}`, input), { ...this.scope, given }) as T;
  }
}

import {
  ComponentResource,
  ComponentResourceOptions,
  CustomResourceOptions,
  Input,
  Output,
  ProviderResource,
  Resource,
  output,
  runtime,
} from "@pulumi/pulumi";
import provider from "@pulumi/pulumi/proto/provider_pb.js";
import { VisibleError } from "./error";
import { rpc } from "./rpc/rpc";

// Types with a `$transform`, which runs in JavaScript and so can't reach a resource made by ssb.
export const transformed = new Set<string>();

type Props = Record<string, unknown>;

// What Pulumi's SDK has but doesn't declare. Its version is pinned, so these can't move.
interface Internals {
  __pulumiType: string;
  __parentResource?: Resource;
  __protect?: boolean;
}
const internals = (resource: Resource) => resource as unknown as Internals;
const settled = (urn: Output<string>) => (urn as unknown as { promise(): Promise<string> }).promise();
const { serializePropertiesReturnDeps } = runtime as unknown as {
  serializePropertiesReturnDeps(label: string, props: Props): Promise<[Props, Map<string, Set<Resource>>]>;
};
const { register: registerProvider } = ProviderResource as unknown as {
  register(provider?: ProviderResource): Promise<string | undefined>;
};

// Resources ssb registered, as Pulumi would answer a read of them.
const reads = new Map<string, provider.InvokeResponse>();

/**
 * Answers reads of those resources here. Asking Pulumi gives the same, but also adds an entry for
 * its built-in provider to the app's state.
 */
function answerReads() {
  const monitor = runtime.getMonitor();
  if (!monitor || reads.size > 0) return;
  const invoke = monitor.invoke;
  monitor.invoke = function (this: unknown, ...call: unknown[]) {
    const [request, callback] = call as Parameters<typeof invoke>;
    const urn = request.getTok() === "pulumi:pulumi:getResource" && request.getArgs()?.getFieldsMap().get("urn")?.getStringValue();
    const known = urn ? reads.get(urn) : undefined;
    if (known) return (callback as unknown as (error: null, answer: provider.InvokeResponse) => void)(null, known);
    return Reflect.apply(invoke, this, call);
  } as typeof invoke;
}

/** Values as plain JSON, and the URNs of the resources each came from. */
async function serialize(label: string, props: Props) {
  const [values, resources] = await serializePropertiesReturnDeps(label, props);
  const from: Record<string, string[]> = {};
  for (const [key, set] of resources) from[key] = await Promise.all([...set].map((r) => settled(r.urn)));
  return { values, from };
}

/**
 * Has ssb's `method` create the resource `parent` is made of, and returns it as the usual Pulumi
 * object, read back by its URN.
 */
export function createInBlood<T extends Resource>(
  method: string,
  type: { new (name: string, args: { name: Input<string> }, opts: CustomResourceOptions): T },
  parent: ComponentResource,
  name: string,
  child: string,
  args: object,
  transform: object | undefined,
  opts: ComponentResourceOptions,
): T {
  const { __pulumiType: kind } = type as unknown as Internals;
  const refuse = (what: string) => {
    throw new VisibleError(`"${name}" uses ${what}, which is not supported for components that ssb creates.`);
  };
  if (typeof transform === "function") refuse("a function as its transform");
  if (transformed.has(kind)) refuse(`$transform on ${kind}`);
  if (opts.aliases || opts.transformations || opts.transforms) refuse("aliases or transformations");

  // Pulumi builds a URN from the types of all parents, except the stack.
  let types = kind;
  for (let p: Resource | undefined = parent; p; p = internals(p).__parentResource) {
    const type = internals(p).__pulumiType;
    if (type !== "pulumi:pulumi:Stack") types = `${type}$${types}`;
  }
  const urn = `urn:pulumi:${runtime.getStack()}::${runtime.getProject()}::${types}::${child}`;

  const create = async () => {
    const settings = await serialize(child, { ...args });
    const own = await serialize(child, { ...transform });
    const made = await rpc.call<{ urn: string; read: string }>(method, {
      monitor: process.env.PULUMI_NODEJS_MONITOR,
      parent: await settled(parent.urn),
      provider: await registerProvider(parent.getProvider(kind)),
      version: require("@pulumi/aws/package.json").version,
      protect: internals(parent).__protect,
      retainOnDelete: opts.retainOnDelete ?? ($app.removal === "retain-all" ? true : undefined),
      app: $app.name,
      stage: $app.stage,
      name,
      args: settings.values,
      from: settings.from,
      transform: own.values,
      transformFrom: own.from,
    });
    if (made.urn !== urn) throw new Error(`Pulumi named the resource ${made.urn}, not ${urn}`);
    answerReads();
    reads.set(urn, provider.InvokeResponse.deserializeBinary(Buffer.from(made.read, "base64")));
    return child;
  };
  // Pulumi waits for every setting before it reads the resource, so this one makes it wait.
  return new type(child, { name: output(create()) }, { parent, urn });
}

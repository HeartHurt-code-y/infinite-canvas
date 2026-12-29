import { parse, type Expression, type Position } from "acorn";
import { decode, encode, type SourceMapMappings } from "@jridgewell/sourcemap-codec";

export const bunDevChunkPrefix = "/_app/dev-js/";

interface Factory {
  readonly id: string;
  readonly code: string;
  readonly dependencies: readonly string[];
  readonly start: Position;
  readonly end: Position;
}

interface SourceRegion {
  readonly start: Position;
  readonly end: Position;
  readonly chunkLine: number;
}

export interface BunDevChunk {
  readonly url: string;
  readonly code: string;
  readonly regions: readonly SourceRegion[];
}

interface NativeSourceMap {
  readonly version: number;
  readonly mappings: string;
  readonly sources: readonly string[];
  readonly sourcesContent: readonly (string | null)[];
  readonly names: readonly string[];
}

export interface DecodedNativeSourceMap extends NativeSourceMap {
  readonly lines: SourceMapMappings;
}

export function decodeNativeSourceMap(value: unknown): DecodedNativeSourceMap {
  const map = value as NativeSourceMap;
  return { ...map, lines: decode(map.mappings) };
}

function literalString(node: Expression | null | undefined) {
  return node?.type === "Literal" && typeof node.value === "string" ? node.value : undefined;
}

/** Bun 1.4's development client calls its runtime with a module factory table and metadata. */
function readClient(source: string) {
  const { body } = parse(source, { ecmaVersion: "latest", sourceType: "module", locations: true });
  const [statement] = body;
  if (body.length !== 1 || statement?.type !== "ExpressionStatement" || statement.expression.type !== "CallExpression") {
    throw new Error("Unrecognized Bun development client");
  }
  const call = statement.expression;
  const [table, metadata] = call.arguments;
  if (call.callee.type !== "ArrowFunctionExpression" || call.callee.body.type !== "BlockStatement" ||
      table?.type !== "ObjectExpression" || metadata?.type !== "ObjectExpression") {
    throw new Error("Bun client has no module factory table");
  }

  const entries = new Map<string, Factory>();
  for (const property of table.properties) {
    if (property.type !== "Property" || !property.loc) throw new Error("Unrecognized Bun module factory");
    const id = literalString(property.key);
    if (id === undefined) throw new Error("Bun factory has no module id");
    const code = source.slice(property.start, property.end);
    const imports = property.value.type === "ArrayExpression" ? property.value.elements[0] : null;
    const dependencies: string[] = [];
    if (imports?.type === "ArrayExpression") {
      for (const item of imports.elements) {
        const name = item?.type === "SpreadElement" ? undefined : literalString(item);
        if (name !== undefined) dependencies.push(name);
      }
    }
    // Bun rewrites statically resolved CommonJS imports to hmr.require("module-id").
    for (const match of code.matchAll(/\bhmr\.require\(\s*("(?:[^"\\]|\\.)*")/g)) {
      dependencies.push(JSON.parse(match[1]) as string);
    }
    entries.set(id, { id, code, dependencies, start: property.loc.start, end: property.loc.end });
  }

  const bootIds = metadata.properties.flatMap(property => {
    if (property.type !== "Property" || property.key.type !== "Identifier" ||
        !["main", "refresh"].includes(property.key.name)) return [];
    const id = literalString(property.value as Expression);
    return id === undefined ? [] : [id];
  });
  const runtimeClassMethods = call.callee.body.body.flatMap(node => node.type === "ClassDeclaration" ? node.body.body : []);
  const method = runtimeClassMethods.find(node => node.type === "MethodDefinition" && node.key.type === "Identifier" && node.key.name === "dynamicImport");
  if (!bootIds.length || !method || method.type !== "MethodDefinition") throw new Error("Bun client entry metadata is missing");
  const [moduleId, options] = method.value.params;
  if (moduleId?.type !== "Identifier" || options?.type !== "Identifier") throw new Error("Bun dynamic import shape changed");
  const runtime = source.slice(call.callee.start, call.callee.end);
  const hook = method.value.body.start - call.callee.start + 1;
  const wrappedRuntime = runtime.slice(0, hook) +
    `const __canvasWaiting = __canvasLoadDeferred(${moduleId.name});` +
    `if (__canvasWaiting) return __canvasWaiting.then(() => this.dynamicImport(${moduleId.name}, ${options.name}));` +
    runtime.slice(hook);
  return {
    entries, bootIds, wrappedRuntime,
    metadata: source.slice(metadata.start, metadata.end),
    sourceMap: source.match(/\/\/# sourceMappingURL=(\/_bun\/client\/[^\s]+\.js\.map)\s*$/)?.[1],
  };
}

function dependenciesOf(ids: readonly string[], factories: ReadonlyMap<string, Factory>): Set<string> {
  const included = new Set<string>();
  const pending = [...ids];
  while (pending.length) {
    const id = pending.pop()!;
    const factory = factories.get(id);
    if (!factory || included.has(id)) continue;
    included.add(id);
    for (const dependency of factory.dependencies) pending.push(dependency);
  }
  return included;
}

function packFactories(factories: Iterable<Factory>, label: string, hasSourceMap: boolean) {
  const limit = 640 * 1024;
  const sorted = [...factories].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const chunks: BunDevChunk[] = [];
  const lookup = new Map<string, string>();
  let group: Factory[] = [];
  let size = 0;
  function flush() {
    if (!group.length) return;
    const regions: SourceRegion[] = [];
    let line = 1;
    const code = group.map(factory => {
      regions.push({ start: factory.start, end: factory.end, chunkLine: line });
      line += factory.end.line - factory.start.line + 1;
      return factory.code;
    }).join(",\n");
    const body = `export default {\n${code}\n};\n`;
    const hash = Bun.CryptoHasher.hash("sha256", body + (hasSourceMap ? "map-v1" : ""), "hex").slice(0, 24);
    const url = `${bunDevChunkPrefix}${label}-${hash}.js`;
    chunks.push({ url, code: body + (hasSourceMap ? `//# sourceMappingURL=${url}.map\n` : ""), regions });
    for (const factory of group) lookup.set(factory.id, url);
    group = [];
    size = 0;
  }
  for (const factory of sorted) {
    if (size + factory.code.length > limit) flush();
    group.push(factory);
    size += factory.code.length;
  }
  flush();
  return { chunks, lookup };
}

export function splitBunDevClient(source: string) {
  const { entries, bootIds, wrappedRuntime, metadata, sourceMap } = readClient(source);
  const eagerIds = dependenciesOf(bootIds, entries);
  if (!eagerIds.size) throw new Error("Bun development entry has no startup dependencies");
  const eager = [...entries.values()].filter(factory => eagerIds.has(factory.id));
  const vendors = packFactories(eager.filter(factory => factory.id.startsWith("node_modules/")), "vendor", Boolean(sourceMap));
  const app = packFactories(eager.filter(factory => !factory.id.startsWith("node_modules/")), "app", Boolean(sourceMap));
  const asyncRoots = new Set<string>();
  for (const { code } of entries.values()) {
    for (const match of code.matchAll(/\bhmr\.dynamicImport\(\s*("(?:[^"\\]|\\.)*")/g)) {
      const id = JSON.parse(match[1]) as string;
      if (entries.has(id) && !eagerIds.has(id)) asyncRoots.add(id);
    }
  }
  const deferredUsers = new Map<string, string[]>();
  for (const root of [...asyncRoots].sort()) {
    for (const id of dependenciesOf([root], entries)) {
      if (eagerIds.has(id)) continue;
      const users = deferredUsers.get(id) ?? [];
      users.push(root);
      deferredUsers.set(id, users);
    }
  }
  // Keep modules with the same set of callers together. Opening a small desktop helper must not fetch a 3D editor.
  const deferredGroups = new Map<string, Factory[]>();
  for (const factory of entries.values()) {
    if (eagerIds.has(factory.id)) continue;
    const group = JSON.stringify(deferredUsers.get(factory.id) ?? []);
    const members = deferredGroups.get(group) ?? [];
    members.push(factory);
    deferredGroups.set(group, members);
  }
  const deferred = [...deferredGroups.values()].map(group => packFactories(group, "lazy", Boolean(sourceMap)));
  const deferredLookup = new Map(deferred.flatMap(group => [...group.lookup]));
  const lazyImports: Record<string, readonly string[]> = Object.create(null);
  for (const id of deferredLookup.keys()) {
    lazyImports[id] = [...new Set([...dependenciesOf([id], entries)].flatMap(dep => {
      const url = deferredLookup.get(dep);
      return url === undefined ? [] : [url];
    }))];
  }

  const startup = [...vendors.chunks, ...app.chunks];
  const imports = startup.map(({ url }, index) => `import part${index} from ${JSON.stringify(url)};`).join("\n");
  const names = startup.map((_, index) => `part${index}`);
  const wrapper = `${imports}
const __canvasModules = Object.assign({}, ${names.join(", ")});
const __canvasDeferred = ${JSON.stringify(lazyImports)};
const __canvasPendingChunks = new Map();
const __canvasReadyChunks = new Set();
function __canvasLoadChunk(url) {
  if (__canvasReadyChunks.has(url)) return;
  let pending = __canvasPendingChunks.get(url);
  if (pending) return pending;
  pending = import(url).then(({ default: entries }) => {
    for (const id of Object.keys(entries)) {
      // A Bun hot-update message can install a newer factory before the cached chunk arrives.
      if (!Object.hasOwn(__canvasModules, id)) __canvasModules[id] = entries[id];
    }
    __canvasReadyChunks.add(url);
  }).finally(() => __canvasPendingChunks.delete(url));
  __canvasPendingChunks.set(url, pending);
  return pending;
}
function __canvasLoadDeferred(id) {
  const urls = Object.hasOwn(__canvasDeferred, id) ? __canvasDeferred[id] : undefined;
  if (!urls || urls.every(url => __canvasReadyChunks.has(url))) return;
  return Promise.all(urls.map(__canvasLoadChunk));
}
(${wrappedRuntime})(__canvasModules, ${metadata});
`;
  return { wrapper, sourceMap, startup: startup.map(chunk => chunk.url), chunks: [...startup, ...deferred.flatMap(group => group.chunks)] };
}

export function chunkSourceMap(regions: readonly SourceRegion[], original: DecodedNativeSourceMap) {
  const sources = new Map<number, number>();
  const names = new Map<number, number>();
  const remap = (table: Map<number, number>, key: number) => {
    if (!table.has(key)) table.set(key, table.size);
    return table.get(key)!;
  };
  const output: SourceMapMappings = [[]];
  for (const { start, end, chunkLine } of regions) {
    for (let line = start.line; line <= end.line; line++) {
      const offset = line === start.line ? start.column : 0;
      const limit = line === end.line ? end.column : Infinity;
      const mapped: SourceMapMappings[number] = [];
      output[chunkLine + line - start.line] = mapped;
      for (const segment of original.lines[line - 1] ?? []) {
        if (segment[0] < offset || segment[0] >= limit) continue;
        if (segment.length === 1) mapped.push([segment[0] - offset]);
        else {
          const prefix = [segment[0] - offset, remap(sources, segment[1]), segment[2], segment[3]] as const;
          mapped.push(segment.length === 5 ? [...prefix, remap(names, segment[4])] : [...prefix]);
        }
      }
    }
  }
  return {
    version: 3,
    sources: [...sources.keys()].map(index => original.sources[index]),
    sourcesContent: [...sources.keys()].map(index => original.sourcesContent[index]),
    names: [...names.keys()].map(index => original.names[index]),
    mappings: encode(output),
  };
}

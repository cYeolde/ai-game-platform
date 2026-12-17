import { parse } from 'acorn';
import type { AnyNode, CallExpression, Expression, ForStatement, Function as AstFunction, MemberExpression, Node } from 'acorn';
import { maxGameBytes } from '../../../packages/contracts/src/generation.js';
import type { Diagnostic } from '../../../packages/contracts/src/generation.js';

export const validatorVersion = 8;
const gameKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'a', 'd', 'w', 's', ' ']);
const mathMethods = new Set(['abs', 'min', 'max', 'round', 'floor', 'ceil', 'trunc', 'sqrt', 'sin', 'cos', 'pow', 'sign', 'hypot', 'atan2']);
const drawArity = new Map([['clear', [1]], ['rect', [5]], ['circle', [4]], ['line', [5, 6]], ['text', [4, 5]], ['image', [5]]]);
const reserved = new Set(['Math', 'Number', 'defineGame', 'undefined', 'NaN', 'Infinity', 'arguments']);
const forbiddenProperties = new Set(['__proto__', 'prototype', 'constructor', 'caller', 'callee', 'arguments']);
const expressionOperators = new Set(['+', '-', '*', '/', '%', '<', '<=', '>', '>=', '===', '!==', '&&', '||', '??']);
type Binding = 'const' | 'local' | 'index' | 'helper' | 'config' | 'state' | 'input' | 'draw';
type Scope = ReadonlyMap<string, Binding>;

const maxDiagnostics = 12;
const maxLoopIterations = 128;
const maxNestedIterations = 512;
const maxExecutionCost = 40_000;
const loopRule = 'Use for (let i = 0; i < N; i++) with an integer literal N from 1 to ' + maxLoopIterations +
  '. The product of nested bounds must be at most ' + maxNestedIterations + '. Do not reassign the index in the body.';
const loopControlRule = 'Replace break and continue with an if guard or a local flag. A helper may also return early.';
const indexRule = 'Use dot notation for named properties and brackets only with an integer literal from 0 to 127 or the current bounded loop index.';

const drawScopeMessage = 'Call drawing methods directly on the second parameter of render(state, draw). Move the drawing calls into render, remove the draw argument from helpers and their call sites, and use helpers only to calculate plain values such as coordinates.';

export const coderContract = [
  'Return raw JavaScript, one top-level defineGame({init(config), update(state, dtMs, input), render(state, draw)}).',
  'You may declare named synchronous helper functions with names starting game_ before defineGame. Use at most eight helpers with at most six distinct named parameters each. Helpers can call earlier helpers. Pass only plain game data.',
  'init returns plain game state. Use config.width, config.height, config.seed and config.assets. Canvas is 720 by 450.',
  'update mutates game state, uses dtMs in milliseconds and returns nothing while running or {outcome:"win"|"lose",score:number,reason:string}.',
  'Use input.keys.includes with a literal supported key: ' + JSON.stringify([...gameKeys]) + '. The space key is one literal space. Use input.justPressed.includes for one-frame key edges. Pointer has x, y, down, justPressed.',
  "Use lowercase literal WASD keys 'w', 'a', 's', 'd' for both input methods.",
  'Use small fixed arrays, typically 16–24 active entities at most and no more than 24 decorative stars. Keep loop bodies short, avoid unnecessary nested loops, and move static work out of per-frame loops.',
  'draw offers clear(color), rect(x,y,w,h,color), circle(x,y,r,color), line(x1,y1,x2,y2,color,width?), text(text,x,y,color,size?), image(assetId,x,y,w,h).',
  drawScopeMessage,
  'If an asset is provided, render must directly draw.image with that exact string ID, positive dimensions, and a position where it is visible on the canvas during play.',
  'Keep game state compact and use finite drawing coordinates, short drawing text and CSS color strings.',
  'Use let/const, plain objects, dense arrays with up to 128 items, if/else, return, simple arithmetic and template strings. No destructuring, break, continue, while, for-of, or array method calls.',
  loopRule,
  indexRule + ' Use fixed array slots for moving entities.',
  'Math supports ' + [...mathMethods].join(', ') + ' and PI. For seeded variation use numeric state. Number(x) is supported.',
  'Use direct methods on draw and input.keys. Use no API beyond this list, callbacks beyond the three game callbacks, dynamic member calls, or nested function declarations.',
].join('\n');

class InvalidGame extends Error {
  constructor(readonly diagnostic: Diagnostic) { super(diagnostic.message); }
}

function reject(node: Node | undefined, code: string, message: string): never {
  throw new InvalidGame({
    code, line: node?.loc?.start.line ?? null, column: node?.loc ? node.loc.start.column + 1 : null, message,
  });
}

export function validateGame(source: string, assetId: string | null): Diagnostic[] {
  if (Buffer.byteLength(source) > maxGameBytes) {
    return [{ code: 'SOURCE_TOO_LARGE', line: null, column: null, message: 'Use at most 64 KiB of JavaScript.' }];
  }
  try {
    const program = parse(source, { ecmaVersion: 2022, sourceType: 'script', locations: true });
    return new GameValidator(assetId).validate(program.body as AnyNode[]);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError) {
      const location = 'loc' in error ? error.loc as { line: number; column: number } : undefined;
      return [{ code: 'INVALID_SYNTAX', line: location?.line ?? null, column: location ? location.column + 1 : null,
        message: error instanceof SyntaxError
          ? 'Check the marked token for a missing delimiter, invalid syntax, or a Markdown fence. Return plain JavaScript.'
          : 'Reduce deeply nested expressions. Use local variables to split them into smaller steps.' }];
    }
    throw error;
  }
}

class GameValidator {
  private readonly diagnostics: Diagnostic[] = [];
  private nodes = 0;
  private loopCost = 1;
  private executionCost = 0;
  private readonly helperCost = new Map<string, number>();
  private rendering = false;
  private drewAsset = false;
  private readonly helpers = new Map<string, number>();

  constructor(private readonly assetId: string | null) {}

  validate(nodes: AnyNode[]): Diagnostic[] {
    try {
      this.program(nodes);
    } catch (error) {
      if (!(error instanceof InvalidGame)) throw error;
      this.diagnostics.push(error.diagnostic);
    }
    return this.diagnostics;
  }

  private check(visit: () => void) {
    try {
      visit();
    } catch (error) {
      if (!(error instanceof InvalidGame) || this.diagnostics.length >= maxDiagnostics - 1 ||
          ['SOURCE_COMPLEXITY', 'EXECUTION_COMPLEXITY'].includes(error.diagnostic.code)) throw error;
      this.diagnostics.push(error.diagnostic);
    }
  }

  private program(nodes: AnyNode[]) {
    const scope = new Map<string, Binding>();
    const registration = nodes.at(-1);
    for (const node of nodes.slice(0, -1)) {
      if (node.type === 'ExpressionStatement' && node === nodes[0] && node.directive === 'use strict') continue;
      this.check(() => {
        if (node.type !== 'FunctionDeclaration') reject(node, 'REGISTRATION', 'Declare only named helpers before defineGame.');
        if (!node.id?.name.startsWith('game_')) reject(node, 'INVALID_BINDING', 'Prefix helper names with game_.');
        if (this.helpers.size >= 8) reject(node, 'SOURCE_COMPLEXITY', 'Use at most eight helpers.');
        this.executionCost = 0;
        this.callback(node, scope);
        const name = this.bind(node.id, 'helper', scope);
        this.helpers.set(name, node.params.length);
        this.helperCost.set(name, this.executionCost);
      });
    }
    if (registration?.type !== 'ExpressionStatement' || registration.expression.type !== 'CallExpression') {
      reject(registration, 'REGISTRATION', 'Register exactly once with defineGame.');
    }
    const call = registration.expression;
    const spec = call.arguments[0];
    if (call.callee.type !== 'Identifier' || call.callee.name !== 'defineGame' || call.arguments.length !== 1 ||
        spec?.type !== 'ObjectExpression' || spec.properties.length !== 3) {
      reject(call, 'REGISTRATION', 'Pass exactly init, update and render to defineGame.');
    }
    const roles = new Map<string, Binding[]>([['init', ['config']], ['update', ['state', 'const', 'input']], ['render', ['state', 'draw']]]);
    let renderHasErrors = false;
    for (const prop of spec.properties) {
      const before = this.diagnostics.length;
      this.rendering = false;
      this.check(() => {
        if (prop.type !== 'Property' || prop.computed || prop.kind !== 'init' || prop.key.type !== 'Identifier' ||
            !['FunctionExpression', 'ArrowFunctionExpression'].includes(prop.value.type)) {
          reject(prop, 'REGISTRATION', 'Use plain method definitions such as render(state, draw) { ... } inside defineGame. Do not use computed names, getters, or spread.');
        }
        const name = prop.key.name;
        const params = roles.get(name);
        if (!params) reject(prop, 'REGISTRATION', 'Provide each of init, update and render exactly once.');
        roles.delete(name);
        this.rendering = name === 'render';
        this.executionCost = 0;
        const signatures = { init: 'init(config)', update: 'update(state, dtMs, input)', render: 'render(state, draw)' };
        this.callback(prop.value as AstFunction, scope, params, signatures[name as keyof typeof signatures]);
      });
      if (this.rendering && before !== this.diagnostics.length) renderHasErrors = true;
    }
    if (this.assetId && !this.drewAsset && !renderHasErrors && !roles.has('render')) {
      reject(call, 'ASSET_REQUIRED', 'Add draw.image(registeredAssetId, x, y, width, height) directly in render. Write the supplied ID as a string literal and use positive dimensions on the canvas.');
    }
  }

  private bind(node: Node | null | undefined, role: Binding, scope: Map<string, Binding>): string {
    const id = node as AnyNode | undefined;
    if (id?.type !== 'Identifier' || reserved.has(id.name) || scope.has(id.name)) {
      reject(node ?? undefined, 'INVALID_BINDING', 'Use a distinct local identifier without destructuring.');
    }
    scope.set(id.name, role);
    return id.name;
  }

  private callback(node: AstFunction, parent: Scope, roles?: Binding[], signature?: string) {
    if ((roles && node.id) || node.async || node.generator || node.body.type !== 'BlockStatement' ||
        (roles ? node.params.length !== roles.length : node.params.length > 6)) {
      reject(node, 'CALLBACK_SIGNATURE', roles ? 'Use the signature ' + signature + ' with simple parameters and a block. Remove async, generator syntax, and any inner function name.'
        : 'Use a synchronous helper with at most six plain parameters and a block.');
    }
    const scope = new Map(parent);
    node.params.forEach((param, index) => this.bind(param, roles?.[index] ?? 'local', scope));
    this.check(() => this.statement(node.body, scope));
  }

  private charge(node: Node, cost: number) {
    this.executionCost += cost * this.loopCost;
    if (this.executionCost > maxExecutionCost) {
      reject(node, 'EXECUTION_COMPLEXITY',
        'Use small fixed arrays (16–24 entities, up to 24 stars), shorter loop bodies and fewer nested loops or repeated helper calls.');
    }
  }

  private count(node: Node) {
    this.charge(node, 1);
    if (++this.nodes > 4000) reject(node, 'SOURCE_COMPLEXITY', 'Use at most 4000 game syntax nodes.');
  }

  private statement(node: Node, scope: Map<string, Binding>) {
    this.count(node);
    const current = node as AnyNode;
    switch (current.type) {
      case 'BlockStatement': {
        const block = new Map(scope);
        for (const child of current.body) this.check(() => this.statement(child, block));
        return;
      }
      case 'VariableDeclaration':
        if (current.kind !== 'var') {
          for (const declaration of current.declarations) {
            const value = declaration.init;
            if (value) this.check(() => this.expression(value, scope));
            this.check(() => this.bind(declaration.id, current.kind === 'const' ? 'const' : 'local', scope));
          }
          return;
        }
        break;
      case 'ExpressionStatement':
        this.expression(current.expression, scope);
        return;
      case 'IfStatement': {
        this.check(() => this.expression(current.test, scope));
        this.check(() => this.statement(current.consequent, new Map(scope)));
        const alternate = current.alternate;
        if (alternate) this.check(() => this.statement(alternate, new Map(scope)));
        return;
      }
      case 'ReturnStatement':
        if (current.argument) this.expression(current.argument, scope);
        return;
      case 'ForStatement':
        this.loop(current, scope);
        return;
    }
    const guidance = current.type === 'BreakStatement' || current.type === 'ContinueStatement' ? loopControlRule
      : 'Replace this ' + current.type + ' with blocks, let/const, if/else, return or a bounded for loop.';
    reject(node, 'STATEMENT_FORBIDDEN', guidance);
  }

  private loop(node: ForStatement, parent: Scope) {
    const { init, test, update } = node;
    const first = init?.type === 'VariableDeclaration' ? init.declarations[0] : undefined;
    const index = first?.id;
    if (init?.type !== 'VariableDeclaration' || init.kind !== 'let' || init.declarations.length !== 1 ||
        index?.type !== 'Identifier' || first?.init?.type !== 'Literal' || first.init.value !== 0 ||
        test?.type !== 'BinaryExpression' || test.operator !== '<' || test.left.type !== 'Identifier' ||
        test.left.name !== index.name || test.right.type !== 'Literal' || typeof test.right.value !== 'number' ||
        !Number.isInteger(test.right.value) || test.right.value < 1 || test.right.value > maxLoopIterations ||
        update?.type !== 'UpdateExpression' || update.operator !== '++' ||
        update.argument.type !== 'Identifier' || update.argument.name !== index.name ||
        this.loopCost * test.right.value > maxNestedIterations) {
      reject(node, 'LOOP_BOUND', loopRule);
    }
    const scope = new Map(parent);
    this.bind(index, 'index', scope);
    this.loopCost *= test.right.value;
    try {
      this.statement(node.body, scope);
    } finally {
      this.loopCost /= test.right.value;
    }
  }

  private expression(node: Node, scope: Scope) {
    this.count(node);
    const current = node as AnyNode;
    switch (current.type) {
      case 'Literal':
        if (validLiteral(current.value)) return;
        break;
      case 'Identifier': {
        const binding = scope.get(current.name);
        if (binding === 'draw') reject(node, 'DRAW_SCOPE', drawScopeMessage);
        if (['const', 'local', 'index', 'state'].includes(binding ?? '')) return;
        return reject(current, 'EXPRESSION_FORBIDDEN', 'Use a declared local variable or a permitted field of state, config or input. Pass only plain data to helpers.');
      }
      case 'ArrayExpression':
        if (current.elements.length > 128) break;
        for (const item of current.elements) {
          if (!item) reject(node, 'INVALID_ARRAY', 'Use dense fixed arrays.');
          this.expression(item, scope);
        }
        return;
      case 'ObjectExpression':
        for (const property of current.properties) {
          if (property.type !== 'Property' || property.computed || property.method || property.kind !== 'init' ||
              !safeProperty(property.key)) reject(property, 'PROPERTY_FORBIDDEN', 'Use plain static data properties.');
          this.expression(property.value, scope);
        }
        return;
      case 'TemplateLiteral':
        for (const value of current.expressions) this.expression(value, scope);
        return;
      case 'UnaryExpression':
        if (!['+', '-', '!'].includes(current.operator)) break;
        this.expression(current.argument, scope);
        return;
      case 'BinaryExpression':
      case 'LogicalExpression':
        if (!expressionOperators.has(current.operator)) {
          return reject(current, 'EXPRESSION_FORBIDDEN', 'Replace this operator with one of ' + [...expressionOperators].join(', ') + '.');
        }
        this.check(() => this.expression(current.left, scope));
        this.check(() => this.expression(current.right, scope));
        return;
      case 'ConditionalExpression':
        this.expression(current.test, scope);
        this.expression(current.consequent, scope);
        this.expression(current.alternate, scope);
        return;
      case 'MemberExpression':
        this.member(current, scope);
        return;
      case 'CallExpression':
        this.call(current, scope);
        return;
      case 'AssignmentExpression':
        if (!['=', '+=', '-=', '*=', '/=', '%='].includes(current.operator)) break;
        this.writable(current.left, scope);
        this.expression(current.right, scope);
        return;
      case 'UpdateExpression':
        this.writable(current.argument, scope);
        return;
    }
    reject(node, 'EXPRESSION_FORBIDDEN', 'Rewrite this ' + current.type + ' using simple local expressions. Avoid destructuring, spread, optional chaining and unsupported operators.');
  }

  private member(node: MemberExpression, scope: Scope) {
    const { object, property, computed } = node;
    if (node.optional) reject(node, 'PROPERTY_FORBIDDEN', 'Use direct data property access.');
    if (computed) {
      const boundedIndex = property.type === 'Literal' && typeof property.value === 'number' &&
        Number.isInteger(property.value) && property.value >= 0 && property.value < 128;
      const loopIndex = property.type === 'Identifier' && scope.get(property.name) === 'index';
      if (!boundedIndex && !loopIndex) reject(node, 'PROPERTY_FORBIDDEN', indexRule);
    } else if (!safeProperty(property) || property.type !== 'Identifier') {
      reject(node, 'PROPERTY_FORBIDDEN', 'Use a plain field like state.x. Replace runtime or prototype properties with your own game data.');
    } else if (object.type === 'Identifier') {
      const role = scope.get(object.name);
      if (role === 'config' && ['width', 'height', 'seed', 'assets'].includes(property.name)) return;
      if (role === 'input' && property.name === 'pointer') return;
      if (object.name === 'Math' && property.name === 'PI') return;
    }
    this.expression(object, scope);
  }

  private writable(target: Node, scope: Scope) {
    const node = target as AnyNode;
    if (node.type === 'Identifier' && scope.get(node.name) === 'local') return;
    if (node.type === 'MemberExpression') {
      let root: Node = node;
      while (root.type === 'MemberExpression') root = (root as MemberExpression).object;
      const id = root as AnyNode;
      if (id.type === 'Identifier' && ['const', 'local', 'state'].includes(scope.get(id.name) ?? '')) {
        this.member(node, scope);
        return;
      }
    }
    reject(target, 'ASSIGNMENT_FORBIDDEN', 'Assign to a let variable or a field of plain game state. Keep const bindings, loop indices and runtime parameters unchanged.');
  }

  private call(node: CallExpression, scope: Scope) {
    const { callee, arguments: args } = node;
    if (node.optional || args.length > 6) reject(node, 'CALL_FORBIDDEN', 'Use direct calls with at most six arguments and no optional chaining.');
    let allowed = false;
    if (callee.type === 'Identifier') {
      const count = callee.name === 'Number' ? 1 : scope.get(callee.name) === 'helper' ? this.helpers.get(callee.name) : undefined;
      if (count !== undefined && args.length !== count) {
        reject(node, 'CALL_ARITY', 'Pass exactly ' + count + ' argument(s) to match the function signature.');
      }
      allowed = count !== undefined;
    }
    if (callee.type === 'MemberExpression' && !callee.optional && !callee.computed && callee.property.type === 'Identifier') {
      const { object, property: { name } } = callee;
      if (object.type === 'Identifier') {
        if (object.name === 'Math') allowed = mathMethods.has(name);
        if (scope.get(object.name) !== 'draw' && drawArity.has(name) && !allowed) {
          reject(node, 'DRAW_SCOPE', drawScopeMessage);
        }
        if (scope.get(object.name) === 'draw') {
          const counts = drawArity.get(name);
          if (!counts) reject(node, 'CALL_FORBIDDEN', 'Use draw.clear, rect, circle, line, text or image directly in render.');
          if (!counts.includes(args.length)) {
            reject(node, 'CALL_ARITY', 'Call draw.' + name + ' with ' + counts.join(' or ') + ' arguments in the documented order.');
          }
          allowed = true;
          if (name === 'image') {
            const id = args[0];
            if (!this.assetId || id?.type !== 'Literal' || id.value !== this.assetId) {
              reject(node, 'ASSET_UNKNOWN', this.assetId
                ? 'Pass the exact asset ID from the supplied design as the first string literal argument to draw.image.'
                : 'Remove draw.image and use drawing primitives because this game has no registered image.');
            }
            if (allowed) {
              const [, x, y, width, height] = args.map(staticNumber);
              if ((width !== undefined && width <= 0) || (height !== undefined && height <= 0) ||
                  (x !== undefined && (x >= 720 || (width !== undefined && x + width <= 0))) ||
                  (y !== undefined && (y >= 450 || (height !== undefined && y + height <= 0)))) {
                reject(node, 'ASSET_NOT_VISIBLE', 'Draw with positive dimensions and keep some of the image inside the canvas.');
              }
            }
            this.drewAsset ||= allowed && this.rendering;
          }
        }
      } else if (name === 'includes' && object.type === 'MemberExpression' && !object.computed && !object.optional &&
                 object.object.type === 'Identifier' && scope.get(object.object.name) === 'input' &&
                 object.property.type === 'Identifier' && ['keys', 'justPressed'].includes(object.property.name)) {
        const key = args[0];
        if (args.length !== 1 || key?.type !== 'Literal' || typeof key.value !== 'string' || !gameKeys.has(key.value)) {
          reject(node, 'UNSUPPORTED_INPUT_KEY', 'Use one literal key supported by the Shell. WASD keys must be lowercase: ' + JSON.stringify([...gameKeys]));
        }
        allowed = true;
      }
    }
    if (allowed && callee.type === 'Identifier') this.charge(node, this.helperCost.get(callee.name) ?? 0);
    if (!allowed) reject(node, 'CALL_FORBIDDEN', 'Use an allowed Math method, Number(value), input.keys.includes with a supported key, or a declared game_ helper with its exact argument count. Replace array methods with a bounded for loop.');
    for (const arg of args) this.check(() => this.expression(arg, scope));
  }
}

function staticNumber(node: Node): number | undefined {
  const value = node as AnyNode;
  if (value.type === 'Literal' && typeof value.value === 'number') return value.value;
  if (value.type === 'UnaryExpression' && value.operator === '-' &&
      value.argument.type === 'Literal' && typeof value.argument.value === 'number') return -value.argument.value;
}

function validLiteral(value: unknown) {
  return value === null || typeof value === 'string' || typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value));
}

function safeProperty(key: Node) {
  const node = key as Expression;
  const name = node.type === 'Identifier' ? node.name : node.type === 'Literal' ? node.value : null;
  return typeof name === 'string' && /^[a-zA-Z_$][\w$]*$/.test(name) && !forbiddenProperties.has(name);
}

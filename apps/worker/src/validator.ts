import { parse } from 'acorn';
import type { AnyNode, CallExpression, Expression, ForStatement, Function as AstFunction, MemberExpression, Node } from 'acorn';
import { maxGameBytes } from '../../../packages/contracts/src/generation.js';
import type { Diagnostic } from '../../../packages/contracts/src/generation.js';

export const validatorVersion = 4;
const gameKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'a', 'd', 'w', 's', ' ']);
const mathMethods = new Set(['abs', 'min', 'max', 'round', 'floor', 'ceil', 'trunc', 'sqrt', 'sin', 'cos', 'pow', 'sign', 'hypot', 'atan2']);
const drawArity = new Map([['clear', [1]], ['rect', [5]], ['circle', [4]], ['line', [5, 6]], ['text', [4, 5]], ['image', [5]]]);
const reserved = new Set(['Math', 'Number', 'defineGame', 'undefined', 'NaN', 'Infinity', 'arguments']);
const forbiddenProperties = new Set(['__proto__', 'prototype', 'constructor', 'caller', 'callee', 'arguments']);
const expressionOperators = new Set(['+', '-', '*', '/', '%', '<', '<=', '>', '>=', '===', '!==', '&&', '||', '??']);
type Binding = 'const' | 'local' | 'index' | 'helper' | 'config' | 'state' | 'input' | 'draw';
type Scope = ReadonlyMap<string, Binding>;

export const coderContract = [
  'Return raw JavaScript, one top-level defineGame({init(config), update(state, dtMs, input), render(state, draw)}).',
  'You may declare named synchronous helper functions with names starting game_ before defineGame. Use at most eight helpers with at most six distinct named parameters each. Helpers can call earlier helpers. Pass only plain game data.',
  'init returns plain game state. Use config.width, config.height, config.seed and config.assets. Canvas is 720 by 450.',
  'update mutates game state, uses dtMs in milliseconds and returns nothing while running or {outcome:"win"|"lose",score:number,reason:string}.',
  'Use input.keys.includes with a literal supported key: ' + JSON.stringify([...gameKeys]) + '. The space key is one literal space. Pointer has x, y, down.',
  'draw offers clear(color), rect(x,y,w,h,color), circle(x,y,r,color), line(x1,y1,x2,y2,color,width?), text(text,x,y,color,size?), image(assetId,x,y,w,h).',
  'If an asset is provided, render must directly draw.image with that exact string ID, positive dimensions, and a position where it is visible on the canvas during play.',
  'Keep game state compact and use finite drawing coordinates, short drawing text and CSS color strings.',
  'Use let/const, plain objects, fixed arrays, if/else, simple arithmetic, template strings and for (let i = 0; i < 32; i++) with a small integer literal bound.',
  'Array subscripts must be integer literals or the protected loop index. Use fixed array slots for moving entities.',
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
    new GameValidator(assetId).program(program.body as AnyNode[]);
    return [];
  } catch (error) {
    if (error instanceof InvalidGame) return [error.diagnostic];
    if (error instanceof SyntaxError || error instanceof RangeError) {
      const location = 'loc' in error ? error.loc as { line: number; column: number } : undefined;
      return [{ code: 'INVALID_SYNTAX', line: location?.line ?? null, column: location ? location.column + 1 : null,
        message: 'Use valid JavaScript and keep expression nesting shallow.' }];
    }
    throw error;
  }
}

class GameValidator {
  private nodes = 0;
  private loopCost = 1;
  private executionCost = 0;
  private readonly helperCost = new Map<string, number>();
  private rendering = false;
  private drewAsset = false;
  private readonly helpers = new Map<string, number>();

  constructor(private readonly assetId: string | null) {}

  program(nodes: AnyNode[]) {
    const scope = new Map<string, Binding>();
    const registration = nodes.at(-1);
    for (const node of nodes.slice(0, -1)) {
      if (node.type === 'ExpressionStatement' && node === nodes[0] && node.directive === 'use strict') continue;
      if (node.type !== 'FunctionDeclaration') reject(node, 'REGISTRATION', 'Declare only named helpers before defineGame.');
      if (!node.id?.name.startsWith('game_')) reject(node, 'INVALID_BINDING', 'Prefix helper names with game_.');
      if (this.helpers.size >= 8) reject(node, 'SOURCE_COMPLEXITY', 'Use at most eight helpers.');
      this.executionCost = 0;
      this.callback(node, scope);
      const name = this.bind(node.id, 'helper', scope);
      this.helpers.set(name, node.params.length);
      this.helperCost.set(name, this.executionCost);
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
    for (const prop of spec.properties) {
      if (prop.type !== 'Property' || prop.computed || prop.kind !== 'init' || prop.key.type !== 'Identifier' ||
          !['FunctionExpression', 'ArrowFunctionExpression'].includes(prop.value.type)) {
        reject(prop, 'REGISTRATION', 'Use synchronous function values for init, update and render.');
      }
      const params = roles.get(prop.key.name);
      if (!params) reject(prop, 'REGISTRATION', 'Provide each game callback once.');
      roles.delete(prop.key.name);
      this.rendering = prop.key.name === 'render';
      this.executionCost = 0;
      this.callback(prop.value as AstFunction, scope, params);
    }
    if (this.assetId && !this.drewAsset) reject(call, 'ASSET_REQUIRED', 'Draw the registered asset directly in render.');
  }

  private bind(node: Node | null | undefined, role: Binding, scope: Map<string, Binding>): string {
    const id = node as AnyNode | undefined;
    if (id?.type !== 'Identifier' || reserved.has(id.name) || scope.has(id.name)) {
      reject(node ?? undefined, 'INVALID_BINDING', 'Use a distinct local identifier without destructuring.');
    }
    scope.set(id.name, role);
    return id.name;
  }

  private callback(node: AstFunction, parent: Scope, roles?: Binding[]) {
    if ((roles && node.id) || node.async || node.generator || node.body.type !== 'BlockStatement' ||
        (roles ? node.params.length !== roles.length : node.params.length > 6)) {
      reject(node, 'CALLBACK_SIGNATURE', roles ? 'Use an anonymous synchronous callback with the required number of plain parameters and a block.'
        : 'Use a synchronous helper with at most six plain parameters and a block.');
    }
    const scope = new Map(parent);
    node.params.forEach((param, index) => this.bind(param, roles?.[index] ?? 'local', scope));
    this.statement(node.body, scope);
  }

  private charge(node: Node, cost: number) {
    this.executionCost += cost * this.loopCost;
    if (this.executionCost > 20_000) reject(node, 'EXECUTION_COMPLEXITY', 'Simplify loops and helpers to reduce per-frame work.');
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
        for (const child of current.body) this.statement(child, block);
        return;
      }
      case 'VariableDeclaration':
        if (current.kind !== 'var') {
          for (const declaration of current.declarations) {
            if (declaration.init) this.expression(declaration.init, scope);
            this.bind(declaration.id, current.kind === 'const' ? 'const' : 'local', scope);
          }
          return;
        }
        break;
      case 'ExpressionStatement':
        this.expression(current.expression, scope);
        return;
      case 'IfStatement':
        this.expression(current.test, scope);
        this.statement(current.consequent, new Map(scope));
        if (current.alternate) this.statement(current.alternate, new Map(scope));
        return;
      case 'ReturnStatement':
        if (current.argument) this.expression(current.argument, scope);
        return;
      case 'ForStatement':
        this.loop(current, scope);
        return;
    }
    reject(node, 'STATEMENT_FORBIDDEN', 'Use only blocks, let/const, if, return and bounded for loops.');
  }

  private loop(node: ForStatement, parent: Scope) {
    const { init, test, update } = node;
    const first = init?.type === 'VariableDeclaration' ? init.declarations[0] : undefined;
    const index = first?.id;
    if (init?.type !== 'VariableDeclaration' || init.kind !== 'let' || init.declarations.length !== 1 ||
        index?.type !== 'Identifier' || first?.init?.type !== 'Literal' || first.init.value !== 0 ||
        test?.type !== 'BinaryExpression' || test.operator !== '<' || test.left.type !== 'Identifier' ||
        test.left.name !== index.name || test.right.type !== 'Literal' || typeof test.right.value !== 'number' ||
        !Number.isInteger(test.right.value) || test.right.value < 1 || test.right.value > 128 ||
        update?.type !== 'UpdateExpression' || update.operator !== '++' ||
        update.argument.type !== 'Identifier' || update.argument.name !== index.name ||
        this.loopCost * test.right.value > 512) {
      reject(node, 'LOOP_BOUND', 'Use for (let i = 0; i < 32; i++) with a small constant bound.');
    }
    const scope = new Map(parent);
    this.bind(index, 'index', scope);
    this.loopCost *= test.right.value;
    this.statement(node.body, scope);
    this.loopCost /= test.right.value;
  }

  private expression(node: Node, scope: Scope) {
    this.count(node);
    const current = node as AnyNode;
    switch (current.type) {
      case 'Literal':
        if (validLiteral(current.value)) return;
        break;
      case 'Identifier':
        if (['const', 'local', 'index', 'state'].includes(scope.get(current.name) ?? '')) return;
        break;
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
        if (!expressionOperators.has(current.operator)) break;
        this.expression(current.left, scope);
        this.expression(current.right, scope);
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
    reject(node, 'EXPRESSION_FORBIDDEN', 'Use only local data and the documented game capabilities.');
  }

  private member(node: MemberExpression, scope: Scope) {
    const { object, property, computed } = node;
    if (node.optional) reject(node, 'PROPERTY_FORBIDDEN', 'Use direct data property access.');
    if (computed) {
      const boundedIndex = property.type === 'Literal' && typeof property.value === 'number' &&
        Number.isInteger(property.value) && property.value >= 0 && property.value < 128;
      const loopIndex = property.type === 'Identifier' && scope.get(property.name) === 'index';
      if (!boundedIndex && !loopIndex) reject(node, 'PROPERTY_FORBIDDEN', 'Use a bounded array index.');
    } else if (!safeProperty(property) || property.type !== 'Identifier') {
      reject(node, 'PROPERTY_FORBIDDEN', 'Use a safe static data property.');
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
    reject(target, 'ASSIGNMENT_FORBIDDEN', 'Write only to local variables and plain game state.');
  }

  private call(node: CallExpression, scope: Scope) {
    const { callee, arguments: args } = node;
    if (node.optional || args.length > 6) reject(node, 'CALL_FORBIDDEN', 'Use direct calls with the documented parameters.');
    let allowed = false;
    if (callee.type === 'Identifier') {
      allowed = (callee.name === 'Number' && args.length === 1) ||
        (scope.get(callee.name) === 'helper' && this.helpers.get(callee.name) === args.length);
    }
    if (callee.type === 'MemberExpression' && !callee.optional && !callee.computed && callee.property.type === 'Identifier') {
      const { object, property: { name } } = callee;
      if (object.type === 'Identifier') {
        if (object.name === 'Math') allowed = mathMethods.has(name);
        if (scope.get(object.name) === 'draw') {
          allowed = drawArity.get(name)?.includes(args.length) ?? false;
          if (name === 'image') {
            const id = args[0];
            if (!this.assetId || id?.type !== 'Literal' || id.value !== this.assetId) {
              reject(node, 'ASSET_UNKNOWN', 'Pass the registered asset ID as a string literal.');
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
                 object.property.type === 'Identifier' && object.property.name === 'keys') {
        const key = args[0];
        if (args.length !== 1 || key?.type !== 'Literal' || typeof key.value !== 'string' || !gameKeys.has(key.value)) {
          reject(node, 'UNSUPPORTED_INPUT_KEY', 'Use one literal key supported by the Shell: ' + JSON.stringify([...gameKeys]));
        }
        allowed = true;
      }
    }
    if (allowed && callee.type === 'Identifier') this.charge(node, this.helperCost.get(callee.name) ?? 0);
    if (!allowed) reject(node, 'CALL_FORBIDDEN', 'Call only the documented math, draw, input and local helper methods.');
    for (const arg of args) this.expression(arg, scope);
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

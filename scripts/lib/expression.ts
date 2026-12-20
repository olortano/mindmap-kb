// Parser and evaluator for exercise formulas. Only the operators, functions and
// constants listed here exist; nothing is ever passed to the JS engine as code.
//
//   expr    = term (("+" | "-") term)*
//   term    = unary (("*" | "/") unary)*
//   unary   = "-" unary | power
//   power   = primary ("^" unary)?          right-associative; -2^2 = -4
//   primary = number | name | name "(" expr ("," expr)* ")" | "(" expr ")"

export class FormulaError extends Error {}

const unary = (apply: (x: number) => number) => ({ arity: 1, apply });
const binary = (apply: (x: number, y: number) => number) => ({
  arity: 2,
  apply,
});

const FUNCTIONS = new Map<
  string,
  { arity: number; apply: (...args: number[]) => number }
>([
  ["sqrt", unary(Math.sqrt)],
  ["abs", unary(Math.abs)],
  ["exp", unary(Math.exp)],
  ["ln", unary(Math.log)],
  ["log10", unary(Math.log10)],
  ["log2", unary(Math.log2)],
  ["sin", unary(Math.sin)],
  ["cos", unary(Math.cos)],
  ["tan", unary(Math.tan)],
  ["asin", unary(Math.asin)],
  ["acos", unary(Math.acos)],
  ["atan", unary(Math.atan)],
  ["floor", unary(Math.floor)],
  ["ceil", unary(Math.ceil)],
  ["round", unary(Math.round)],
  ["atan2", binary(Math.atan2)],
  ["min", binary(Math.min)],
  ["max", binary(Math.max)],
]);

const CONSTANTS = new Map([
  ["pi", Math.PI],
  ["e", Math.E],
]);

export const isReservedName = (name: string) =>
  FUNCTIONS.has(name) || CONSTANTS.has(name);

type Node =
  | { type: "number"; value: number }
  | { type: "variable"; name: string }
  | { type: "negate"; operand: Node }
  | { type: "binary"; op: string; left: Node; right: Node; rightText: string }
  | { type: "call"; name: string; args: Node[] };

type Token = {
  type: "number" | "name" | "symbol" | "end";
  text: string;
  start: number;
  end: number;
};

function tokenize(source: string): Token[] {
  const pattern =
    /\s*(?:(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([A-Za-z][A-Za-z0-9_]*)|([-+*/^(),]))/y;
  const tokens: Token[] = [];
  const length = source.trimEnd().length;
  while (pattern.lastIndex < length) {
    const at = pattern.lastIndex;
    const match = pattern.exec(source);
    if (!match) {
      const column = at + source.slice(at).search(/\S/);
      throw new FormulaError(
        `parse error at column ${column + 1}: unexpected character "${source[column]}"`,
      );
    }
    const text = (match[1] ?? match[2] ?? match[3])!;
    const end = pattern.lastIndex;
    const type = match[1] ? "number" : match[2] ? "name" : "symbol";
    tokens.push({ type, text, start: end - text.length, end });
  }
  tokens.push({ type: "end", text: "", start: length, end: length });
  return tokens;
}

export type Formula = {
  variables: Set<string>;
  evaluate: (scope: ReadonlyMap<string, number>) => number;
};

export function parseFormula(source: string): Formula {
  const tokens = tokenize(source);
  const variables = new Set<string>();
  let position = 0;

  const peek = () => tokens[position]!;
  const isSymbol = (...symbols: string[]) =>
    peek().type === "symbol" && symbols.includes(peek().text);
  const fail = (expected: string): never => {
    const token = peek();
    const found = token.type === "end" ? "end of formula" : `"${token.text}"`;
    throw new FormulaError(
      `parse error at column ${token.start + 1}: expected ${expected}, found ${found}`,
    );
  };
  const expectSymbol = (symbol: string) => {
    if (!isSymbol(symbol)) fail(`"${symbol}"`);
    position++;
  };

  const operation = (left: Node, parseRight: () => Node): Node => {
    const op = tokens[position++]!.text;
    const start = peek().start;
    const right = parseRight();
    const rightText = source.slice(start, tokens[position - 1]!.end);
    return { type: "binary", op, left, right, rightText };
  };

  function parseExpression(): Node {
    let node = parseTerm();
    while (isSymbol("+", "-")) node = operation(node, parseTerm);
    return node;
  }
  function parseTerm(): Node {
    let node = parseUnary();
    while (isSymbol("*", "/")) node = operation(node, parseUnary);
    return node;
  }
  function parseUnary(): Node {
    if (!isSymbol("-")) return parsePower();
    position++;
    return { type: "negate", operand: parseUnary() };
  }
  function parsePower(): Node {
    const base = parsePrimary();
    return isSymbol("^") ? operation(base, parseUnary) : base;
  }
  function parsePrimary(): Node {
    const token = peek();
    if (token.type === "number") {
      position++;
      const value = Number(token.text);
      if (!Number.isFinite(value)) {
        throw new FormulaError(`number ${token.text} is too large`);
      }
      return { type: "number", value };
    }
    if (token.type === "name") {
      position++;
      if (isSymbol("(")) return parseCall(token.text);
      const constant = CONSTANTS.get(token.text);
      if (constant !== undefined) return { type: "number", value: constant };
      variables.add(token.text);
      return { type: "variable", name: token.text };
    }
    if (isSymbol("(")) {
      position++;
      const inner = parseExpression();
      expectSymbol(")");
      return inner;
    }
    return fail("a number, name or parenthesis");
  }
  function parseCall(name: string): Node {
    const fn = FUNCTIONS.get(name);
    if (!fn) {
      throw new FormulaError(
        `unknown function "${name}"; allowed: ${[...FUNCTIONS.keys()].join(", ")}`,
      );
    }
    expectSymbol("(");
    const args = [parseExpression()];
    while (isSymbol(",")) {
      position++;
      args.push(parseExpression());
    }
    expectSymbol(")");
    if (args.length !== fn.arity) {
      throw new FormulaError(
        `${name}() takes ${fn.arity} argument(s), got ${args.length}`,
      );
    }
    return { type: "call", name, args };
  }

  const root = parseExpression();
  if (peek().type !== "end") fail("an operator or end of formula");
  return { variables, evaluate: (scope) => evaluate(root, scope) };
}

// Every intermediate value is checked: 1 / (1 / 0) must not pass as 0.
function evaluate(node: Node, scope: ReadonlyMap<string, number>): number {
  switch (node.type) {
    case "number":
      return node.value;
    case "variable": {
      const value = scope.get(node.name);
      if (value === undefined) {
        throw new FormulaError(`no value for parameter "${node.name}"`);
      }
      return value;
    }
    case "negate":
      return -evaluate(node.operand, scope);
    case "binary": {
      const left = evaluate(node.left, scope);
      const right = evaluate(node.right, scope);
      if (node.op === "/" && right === 0) {
        throw new FormulaError(`division by zero: ${node.rightText} = 0`);
      }
      return finite(applyOperator(node.op, left, right), `"${node.op}"`);
    }
    case "call": {
      const args = node.args.map((arg) => evaluate(arg, scope));
      return finite(
        FUNCTIONS.get(node.name)!.apply(...args),
        `${node.name}(${args.join(", ")})`,
      );
    }
  }
}

function applyOperator(op: string, left: number, right: number): number {
  switch (op) {
    case "+":
      return left + right;
    case "-":
      return left - right;
    case "*":
      return left * right;
    case "/":
      return left / right;
    default:
      return left ** right;
  }
}

function finite(value: number, operation: string): number {
  if (!Number.isFinite(value)) {
    throw new FormulaError(`${operation} gives ${value}`);
  }
  return value;
}

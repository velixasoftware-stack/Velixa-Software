/**
 * Calculated parameters (Chief Admin > Masters > parameter > Formula).
 * A formula uses other parameters by id - {12} - so renaming a parameter never
 * breaks it, plus AGE (the patient's age in years), numbers, + - * / ^ and
 * brackets. e.g. MCH = {14} * 10 / {15}   LDL = {21} - {22} - {23} / 5
 * Parsed by hand (no eval), so a formula can never run code.
 * Keep in step with client/src/utils/formula.js.
 */
function tokenize(text) {
  const tokens = [];
  const s = String(text || '');
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if ('+-*/^()'.includes(ch)) { tokens.push({ t: 'op', v: ch }); i += 1; continue; }
    if (ch === '{') {
      const end = s.indexOf('}', i);
      const id = end > i ? s.slice(i + 1, end).trim() : '';
      if (!/^\d+$/.test(id)) throw new Error('Use {parameter} references from the list');
      tokens.push({ t: 'ref', v: Number(id) });
      i = end + 1;
      continue;
    }
    const num = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i));
    if (num) { tokens.push({ t: 'num', v: Number(num[1]) }); i += num[1].length; continue; }
    if (/^AGE\b/i.test(s.slice(i))) { tokens.push({ t: 'age' }); i += 3; continue; }
    throw new Error(`Unexpected "${ch}" in formula`);
  }
  return tokens;
}

// Builds a tree: { n } number, { ref }, { age }, { op, a, b }, { neg }.
function parse(text) {
  const tokens = tokenize(text);
  let pos = 0;
  const peek = () => tokens[pos];
  const isOp = (v) => peek()?.t === 'op' && peek().v === v;
  function primary() {
    const tok = tokens[pos];
    if (!tok) throw new Error('Formula ends too early');
    pos += 1;
    if (tok.t === 'num') return { n: tok.v };
    if (tok.t === 'ref') return { ref: tok.v };
    if (tok.t === 'age') return { age: true };
    if (tok.t === 'op' && tok.v === '(') {
      const e = expr();
      if (!isOp(')')) throw new Error('Missing )');
      pos += 1;
      return e;
    }
    throw new Error(`Unexpected "${tok.v}" in formula`);
  }
  function unary() {
    if (isOp('-')) { pos += 1; return { neg: unary() }; }
    if (isOp('+')) { pos += 1; return unary(); }
    return primary();
  }
  function power() {
    const base = unary();
    if (isOp('^')) { pos += 1; return { op: '^', a: base, b: power() }; }
    return base;
  }
  function term() {
    let left = power();
    while (isOp('*') || isOp('/')) { const op = tokens[pos].v; pos += 1; left = { op, a: left, b: power() }; }
    return left;
  }
  function expr() {
    let left = term();
    while (isOp('+') || isOp('-')) { const op = tokens[pos].v; pos += 1; left = { op, a: left, b: term() }; }
    return left;
  }
  if (!tokens.length) throw new Error('Formula is empty');
  const tree = expr();
  if (pos < tokens.length) throw new Error(`Unexpected "${tokens[pos].v ?? ''}" in formula`);
  return tree;
}

function refsOf(tree, out = new Set()) {
  if (!tree) return out;
  if (tree.ref != null) out.add(tree.ref);
  refsOf(tree.a, out); refsOf(tree.b, out); refsOf(tree.neg, out);
  return out;
}

/** The parameter ids a formula uses; [] when it doesn't parse. */
function formulaRefs(text) {
  try { return [...refsOf(parse(text))]; } catch { return []; }
}

/** null when the formula is fine, otherwise what is wrong with it. */
function formulaError(text) {
  try { parse(text); return null; } catch (e) { return e.message; }
}

/**
 * The formula's value, or null when a parameter it needs has no number yet
 * (or it divides by zero). valueOf(id) -> the entered value; age in years.
 */
function evaluateFormula(text, valueOf, age, decimals = 2) {
  let tree;
  try { tree = parse(text); } catch { return null; }
  const run = (n) => {
    if (n.n != null) return n.n;
    if (n.age) { const a = Number(age); return age === '' || age == null || Number.isNaN(a) ? NaN : a; }
    if (n.ref != null) {
      const raw = valueOf(n.ref);
      const v = Number(raw);
      return raw === '' || raw == null || Number.isNaN(v) ? NaN : v;
    }
    if (n.neg) return -run(n.neg);
    const a = run(n.a); const b = run(n.b);
    switch (n.op) {
      case '+': return a + b;
      case '-': return a - b;
      case '*': return a * b;
      case '/': return b === 0 ? NaN : a / b;
      case '^': return a ** b;
      default: return NaN;
    }
  };
  const v = run(tree);
  if (!Number.isFinite(v)) return null;
  const d = Number.isInteger(Number(decimals)) && Number(decimals) >= 0 && Number(decimals) <= 4 ? Number(decimals) : 2;
  return v.toFixed(d);
}

/** Patient age in years, for AGE in a formula. */
function ageInYears(age, ageUnit) {
  const a = Number(age);
  if (age === '' || age == null || Number.isNaN(a)) return null;
  if (ageUnit === 'Months') return a / 12;
  if (ageUnit === 'Days') return a / 365;
  return a;
}

/** Differential count rule: the entered % values must add up to 100. */
function differentialTotal(values) {
  const nums = values.filter((v) => v !== '' && v != null && !Number.isNaN(Number(v))).map(Number);
  return { entered: nums.length, total: Math.round(nums.reduce((s, n) => s + n, 0) * 100) / 100 };
}

module.exports = { formulaRefs, formulaError, evaluateFormula, ageInYears, differentialTotal };

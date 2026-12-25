// @ts-nocheck
/**
 * Runs WGSL on the processor: reads the part of the language that three.js writes and turns it into JavaScript, component by
 * component, with every float rounded to 32 bits. Counts what each stretch of code costs while it is at it.
 *
 * Not covered: pointers, compute shaders, derivatives (textureSample of a texture with mip levels is refused).
 */

// ------------------------------------------------------------------ words
const TOKEN = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|(0[xX][0-9a-fA-F]+[iu]?|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[iufh]?)|([A-Za-z_]\w*)|(->|&&|\|\||<<=|>>=|<<|>>|<=|>=|==|!=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|\+\+|--|[-+*\/%&|^!~<>=(){}\[\];:,.@?])/y;
function words(code) {
  const out = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < code.length) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(code);
    if (!m) throw new Error('word at ' + code.slice(at, at + 60));
    if (m[1] !== undefined) out.push({ k: 'num', v: m[1] });
    else if (m[2] !== undefined) out.push({ k: 'id', v: m[2] });
    else if (m[3] !== undefined) out.push({ k: 'op', v: m[3] });
  }
  out.push({ k: 'end', v: '' });
  return out;
}

// ------------------------------------------------------------------ types
const F = { k: 'f32' }, I = { k: 'i32' }, U = { k: 'u32' }, B = { k: 'bool' }, AF = { k: 'af' }, AI = { k: 'ai' };
const vec = (n, t) => ({ k: 'vec', n, t });
const isScalar = (t) => t.k === 'f32' || t.k === 'i32' || t.k === 'u32' || t.k === 'bool' || t.k === 'af' || t.k === 'ai';
const elem = (t) => (t.k === 'vec' ? t.t : t.k === 'mat' ? t.t : t);
function count(t) {
  if (isScalar(t)) return 1;
  if (t.k === 'vec') return t.n;
  if (t.k === 'mat') return t.c * t.r;
  if (t.k === 'array') return t.n * count(t.t);
  if (t.k === 'struct') return t.fields.reduce((s, f) => s + count(f.t), 0);
  return 0;
}
function align(t) {
  if (isScalar(t)) return 4;
  if (t.k === 'vec') return t.n === 2 ? 8 : 16;
  if (t.k === 'mat') return t.r === 2 ? 8 : 16;
  if (t.k === 'array') return align(t.t);
  if (t.k === 'struct') return Math.max(...t.fields.map((f) => align(f.t)));
  throw new Error('align ' + t.k);
}
const up = (x, a) => Math.ceil(x / a) * a;
function size(t) {
  if (isScalar(t)) return 4;
  if (t.k === 'vec') return t.n * 4;
  if (t.k === 'mat') return t.c * up(t.r * 4, align(t));
  if (t.k === 'array') return t.n * up(size(t.t), align(t.t));
  if (t.k === 'struct') { let at = 0; for (const f of t.fields) { at = up(at, align(f.t)); f.at = at; at += size(f.t); } return up(at, align(t)); }
  throw new Error('size ' + t.k);
}

// ------------------------------------------------------------------ sentences
class Parser {
  constructor(code) { this.w = words(code); this.i = 0; this.structs = {}; this.globals = []; this.fns = {}; this.alias = {}; }
  get cur() { return this.w[this.i]; }
  is(v) { return this.cur.v === v && this.cur.k !== 'num'; }
  eat(v) { if (this.is(v)) { this.i++; return true; } return false; }
  need(v) { if (!this.eat(v)) throw new Error(`wanted ${v}, found ${this.cur.v} near ${this.w.slice(Math.max(0, this.i - 12), this.i + 8).map((x) => x.v).join(' ')}`); }
  name() { const t = this.cur; if (t.k !== 'id') throw new Error('name, found ' + t.v); this.i++; return t.v; }
  /** `>>` closes two lists. */
  close() {
    if (this.is('>>')) { this.w[this.i] = { k: 'op', v: '>' }; return; }
    if (this.is('>=')) { this.w[this.i] = { k: 'op', v: '=' }; return; }
    this.need('>');
  }
  attributes() {
    const a = {};
    while (this.eat('@')) {
      const n = this.name();
      const args = [];
      if (this.eat('(')) { while (!this.is(')')) { args.push(this.cur.v); this.i++; this.eat(','); } this.need(')'); }
      a[n] = args;
    }
    return a;
  }
  type() {
    const n = this.name();
    if (n === 'f32' || n === 'f16') return F;
    if (n === 'i32') return I;
    if (n === 'u32') return U;
    if (n === 'bool') return B;
    let m;
    if ((m = /^vec([234])([fiu]?)$/.exec(n))) {
      if (m[2]) return vec(+m[1], { f: F, i: I, u: U }[m[2]]);
      if (!this.is('<')) return { k: 'vec', n: +m[1], t: null };
      this.need('<'); const t = this.type(); this.close(); return vec(+m[1], t);
    }
    if ((m = /^mat([234])x([234])(f?)$/.exec(n))) {
      if (this.eat('<')) { this.type(); this.close(); }
      return { k: 'mat', c: +m[1], r: +m[2], t: F };
    }
    if (n === 'array') {
      if (!this.eat('<')) return { k: 'array', t: null, n: 0 };
      const t = this.type(); let len = 0;
      if (this.eat(',')) { len = parseInt(this.cur.v); this.i++; }
      this.close(); return { k: 'array', t, n: len };
    }
    if (n === 'sampler' || n === 'sampler_comparison') return { k: 'sampler' };
    if (/^texture_/.test(n)) { let of = F; if (this.eat('<')) { of = this.type(); while (this.eat(',')) this.name(); this.close(); } return { k: 'tex', of, depth: /depth/.test(n) }; }
    if (this.structs[n]) return this.structs[n];
    if (this.alias[n]) return this.alias[n];
    throw new Error('type ' + n);
  }
  program() {
    while (this.cur.k !== 'end') {
      if (this.eat(';')) continue;
      if (this.is('enable') || this.is('diagnostic') || this.is('requires')) { while (!this.eat(';')) this.i++; continue; }
      const at = this.attributes();
      if (this.eat('struct')) {
        const n = this.name(); this.need('{');
        const fields = [];
        while (!this.is('}')) { const a = this.attributes(); const f = this.name(); this.need(':'); fields.push({ name: f, t: this.type(), a }); this.eat(','); }
        this.need('}');
        this.structs[n] = { k: 'struct', name: n, fields };
      } else if (this.eat('alias')) { const n = this.name(); this.need('='); this.alias[n] = this.type(); this.need(';');
      } else if (this.eat('var')) {
        const space = [];
        if (this.eat('<')) { while (!this.is('>')) { space.push(this.cur.v); this.i++; this.eat(','); } this.need('>'); }
        const n = this.name(); let t = null, init = null;
        if (this.eat(':')) t = this.type();
        if (this.eat('=')) init = this.expr();
        this.need(';');
        this.globals.push({ name: n, t, init, space: space[0] ?? 'handle', a: at });
      } else if (this.eat('const')) {
        const n = this.name(); let t = null; if (this.eat(':')) t = this.type(); this.need('='); const init = this.expr(); this.need(';');
        this.globals.push({ name: n, t, init, space: 'const', a: at });
      } else if (this.eat('fn')) {
        const n = this.name(); this.need('(');
        const params = [];
        while (!this.is(')')) { const a = this.attributes(); const p = this.name(); this.need(':'); params.push({ name: p, t: this.type(), a }); this.eat(','); }
        this.need(')');
        let ret = null, ra = {};
        if (this.eat('->')) { ra = this.attributes(); ret = this.type(); }
        this.fns[n] = { name: n, params, ret, ra, a: at, body: this.block() };
      } else throw new Error('top level ' + this.cur.v);
    }
    return this;
  }
  block() { this.need('{'); const s = []; while (!this.is('}')) { const x = this.statement(); if (x) s.push(x); } this.need('}'); return s; }
  simple() {
    // assignment, increment or call, without the semicolon
    if (this.is('let') || this.is('var') || this.is('const')) {
      const kind = this.name();
      const n = this.name(); let t = null, init = null;
      if (this.eat(':')) t = this.type();
      if (this.eat('=')) init = this.expr();
      return { s: kind === 'var' ? 'var' : 'let', n, t, init };
    }
    const target = this.unary();
    if (this.eat('++')) return { s: 'set', target, op: '+', v: { e: 'num', v: '1' } };
    if (this.eat('--')) return { s: 'set', target, op: '-', v: { e: 'num', v: '1' } };
    if (this.eat('=')) return { s: 'set', target, op: null, v: this.expr() };
    const m = /^(\+|-|\*|\/|%|&|\||\^|<<|>>)=$/.exec(this.cur.v);
    if (m) { this.i++; return { s: 'set', target, op: m[1], v: this.expr() }; }
    if (target.e === 'call') return { s: 'call', call: target };
    throw new Error('statement near ' + this.w.slice(this.i - 5, this.i + 5).map((x) => x.v).join(' '));
  }
  statement() { const from = this.i, x = this.sentence(); if (x) x.text = this.w.slice(from, Math.min(this.i, from + 60)).map((t) => t.v).join(' '); return x; }
  sentence() {
    if (this.eat(';')) return null;
    if (this.is('{')) return { s: 'block', body: this.block() };
    if (this.eat('if')) {
      const c = this.expr(); const a = this.block(); let b = null;
      if (this.eat('else')) b = this.is('if') ? [this.statement()] : this.block();
      return { s: 'if', c, a, b };
    }
    if (this.eat('for')) {
      this.need('(');
      const init = this.is(';') ? null : this.simple(); this.need(';');
      const c = this.is(';') ? null : this.expr(); this.need(';');
      const step = this.is(')') ? null : this.simple(); this.need(')');
      return { s: 'for', init, c, step, body: this.block() };
    }
    if (this.eat('while')) { const c = this.expr(); return { s: 'for', init: null, c, step: null, body: this.block() }; }
    if (this.eat('loop')) return { s: 'for', init: null, c: null, step: null, body: this.block() };
    if (this.eat('break')) { this.need(';'); return { s: 'break' }; }
    if (this.eat('continue')) { this.need(';'); return { s: 'continue' }; }
    if (this.eat('discard')) { this.need(';'); return { s: 'discard' }; }
    if (this.eat('return')) { const v = this.is(';') ? null : this.expr(); this.need(';'); return { s: 'return', v }; }
    const x = this.simple(); this.need(';'); return x;
  }
  expr(min = 0) {
    const P = { '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5, '==': 6, '!=': 6, '<': 7, '>': 7, '<=': 7, '>=': 7, '<<': 8, '>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10 };
    let a = this.unary();
    for (;;) {
      const p = this.cur.k === 'op' ? P[this.cur.v] : undefined;
      if (p === undefined || p <= min) return a;
      const op = this.cur.v; this.i++;
      a = { e: 'bin', op, a, b: this.expr(p) };
    }
  }
  unary() {
    if (this.eat('-')) return { e: 'neg', a: this.unary() };
    if (this.eat('!')) return { e: 'not', a: this.unary() };
    if (this.eat('~')) return { e: 'inv', a: this.unary() };
    let x;
    if (this.eat('(')) { x = this.expr(); this.need(')'); }
    else if (this.cur.k === 'num') { x = { e: 'num', v: this.cur.v }; this.i++; }
    else if (this.is('true') || this.is('false')) { x = { e: 'bool', v: this.cur.v === 'true' }; this.i++; }
    else {
      const n = this.cur.v;
      const typed = /^(vec[234][fiu]?|mat[234]x[234]f?|array|f32|i32|u32|bool)$/.test(n) || this.structs[n];
      if (typed) { const t = this.type(); this.need('('); x = { e: 'make', t, args: this.args() }; }
      else if (n === 'bitcast') { this.i++; this.need('<'); const t = this.type(); this.close(); this.need('('); x = { e: 'bitcast', t, args: this.args() }; }
      else { this.name(); x = this.eat('(') ? { e: 'call', n, args: this.args() } : { e: 'id', n }; }
    }
    for (;;) {
      if (this.eat('.')) x = { e: 'dot', a: x, f: this.name() };
      else if (this.eat('[')) { const i = this.expr(); this.need(']'); x = { e: 'at', a: x, i }; }
      else return x;
    }
  }
  args() { const a = []; while (!this.is(')')) { a.push(this.expr()); this.eat(','); } this.need(')'); return a; }
}

// ------------------------------------------------------------------ JavaScript
const FR = Math.fround;
/** What a scalar operation costs. em = the slow unit (roots, powers, logs, sines, divisions). */
const newCost = () => ({ alu: 0, em: 0, uni: 0, sample: 0, load: 0, size: 0 });

class Maker {
  constructor(prog, options) { this.p = prog; this.o = options; this.blocks = []; this.varying = new Set(options.varying ?? []); this.n = 0; this.changed = false; this.fnOut = {}; this.unit = { alu: 0, em: 0, vary: false }; this.ops = new Map(); this.live = []; this.seen = [new Map()]; this.known = new Map(); }
  tmp() { return `t${this.n++}`; }
  line(s) { this.out.push(s); }
  /** Opens a stretch of code that runs as one: its cost is counted once per run. */
  open() { this.seen.push(new Map()); this.block = newCost(); this.blocks.push(this.block); this.line(`N[${this.blocks.length - 1}]++;`); }
  /**
   * One value, `alu` and `em` = what working it out costs. Worked out once and reused wherever the same expression comes again in
   * code that this one always precedes, as a shader compiler does; what nobody uses is not counted (see settle()).
   */
  H(js, alu = 0, em = 0, vary = false) {
    for (let i = this.seen.length - 1; i >= 0; i--) { const h = this.seen[i].get(js); if (h !== undefined) return h; }
    const t = this.tmp();
    this.line(`const ${t}=${js};`);
    this.seen.at(-1).set(js, t);
    this.ops.set(t, { block: this.block, alu, em, vary, args: js.match(/\bt\d+\b/g) ?? [], js, at: this.at });
    return t;
  }
  hold(js) { return this.H(js); }
  /** Reads a variable whose value is not known: never shared with an earlier read. */
  fresh(c) { const t = this.tmp(); this.line(`const ${t}=${c};`); this.ops.set(t, { block: this.block, alu: 0, em: 0, vary: true, args: [], js: c }); this.known.set(c, t); return t; }
  keep(c) { for (const x of c) if (/^t\d+$/.test(x)) this.live.push(x); }
  /** After the code is made: drops dead values, melts a product into the one sum that uses it, adds up the blocks. */
  settle() {
    const { ops } = this, uses = new Map(), todo = [...this.live], alive = new Set();
    while (todo.length) { const t = todo.pop(); if (alive.has(t)) continue; alive.add(t); const o = ops.get(t); if (o) for (const x of o.args) todo.push(x); }
    for (const t of alive) for (const x of new Set(ops.get(t)?.args ?? [])) uses.set(x, (uses.get(x) ?? 0) + 1);
    const melted = new Set();
    for (const t of alive) {
      const o = ops.get(t); if (!o || !o.alu || !/^fr\(-?[\w.]+[+-]/.test(o.js)) continue;
      const m = o.args.find((x) => { const q = ops.get(x); return q && !melted.has(x) && uses.get(x) === 1 && q.alu === 1 && /^fr\([\w.-]+\*[^*]+\)$/.test(q.js) && q.vary === o.vary; });
      if (m) melted.add(m);
    }
    for (const t of alive) { const o = ops.get(t); if (!o || melted.has(t)) continue; if (o.vary) { o.block.alu += o.alu; o.block.em += o.em; if (o.alu || o.em) { const k = this.blocks.indexOf(o.block) + '|' + o.at; const q = (this.lines ??= new Map()).get(k) ?? [0, 0]; q[0] += o.alu; q[1] += o.em; this.lines.set(k, q); } } else o.block.uni += o.alu + o.em; }
  }
  val(t, c, vary) { return { t, c, vary: !!vary }; }

  program(stage) {
    this.out = [];
    const { p } = this;
    this.env = [{}];
    const uniforms = [];
    this.priv = [];
    for (const g of p.globals) {
      const group = g.a.group?.[0], binding = g.a.binding?.[0];
      if (g.space === 'uniform' || g.space === 'storage') { size(g.t); this.env[0][g.name] = { kind: 'buffer', t: g.t, js: `B_${g.name}` }; uniforms.push({ js: `B_${g.name}`, group: +group, binding: +binding, kind: 'buffer', name: g.name }); }
      else if (g.space === 'handle') { this.env[0][g.name] = { kind: 'handle', t: g.t, js: `H_${g.name}` }; uniforms.push({ js: `H_${g.name}`, group: +group, binding: +binding, kind: g.t.k, name: g.name }); }
      else if (g.space === 'private') { this.env[0][g.name] = this.declare(g.name, g.t, 'G_'); this.priv.push(g); }
      else if (g.space === 'const') { this.block = newCost(); const v = this.expr(g.init); this.env[0][g.name] = { kind: 'value', v }; }
    }
    const used = [];
    this.make = (name) => { if (!this.fnOut[name]) { this.fnOut[name] = true; const f = p.fns[name]; const saved = [this.out, this.env, this.block, this.fn, this.control, this.seen, this.known]; this.out = []; this.seen = [new Map()]; this.known = new Map(); this.env = [this.env[0]]; this.control = false; this.fnOut[name] = this.func(f); used.push(this.out.join('\n')); [this.out, this.env, this.block, this.fn, this.control, this.seen, this.known] = saved; } };
    const main = Object.values(p.fns).find((f) => f.a[stage] !== undefined);
    this.control = false;
    this.main = main;
    this.fnOut[main.name] = this.func(main, true);
    this.settle();
    const decl = Object.values(this.env[0]).filter((v) => v.kind === 'var').map((v) => v.decl).join('\n');
    return { js: `"use strict";\nconst R=X.R;\n${uniforms.map((u) => `const ${u.js}=X.bind(${u.group},${u.binding},${JSON.stringify(u.kind)});`).join('\n')}\n${decl}\n${used.join('\n')}\n${this.out.join('\n')}\nreturn main;`, uniforms, main };
  }
  declare(name, t, prefix) {
    const n = count(t);
    const js = `${prefix}${name}_${this.n++}`;
    const hasArray = (x) => x.k === 'array' || (x.k === 'struct' && x.fields.some((f) => hasArray(f.t)));
    const id = prefix + name + (prefix === 'G_' ? '' : `@${this.fn?.name}`);
    if (hasArray(t)) return { kind: 'var', t, c: Array.from({ length: n }, (_, i) => `${js}[${i}]`), arr: js, decl: `const ${js}=new Float64Array(${n});`, id, zero: `${js}.fill(0);` };
    const c = Array.from({ length: n }, (_, i) => `${js}_${i}`);
    return { kind: 'var', t, c, decl: n ? `let ${c.map((x) => `${x}=0`).join(',')};` : '', id, zero: n ? `${c.join('=')}=0;` : '' };
  }
  look(n) { for (let i = this.env.length - 1; i >= 0; i--) if (Object.prototype.hasOwnProperty.call(this.env[i], n)) return this.env[i][n]; return null; }

  func(f, isMain = false) {
    this.fn = f;
    const scope = {};
    this.env.push(scope);
    const names = [];
    const inputs = [];
    for (const p of f.params) {
      const c = Array.from({ length: count(p.t) }, (_, i) => `a_${p.name}_${i}`);
      names.push(...c);
      // Parameters: varying unless every call passes something uniform; user functions are treated as varying by their calls.
      const flat = p.a.interpolate?.[0] === 'flat';
      scope[p.name] = { kind: 'value', v: this.val(p.t, c, isMain ? !flat : true) };
      inputs.push({ name: p.name, t: p.t, a: p.a, n: c.length });
    }
    const js = isMain ? 'main' : `f_${f.name}`;
    this.line(`function ${js}(${names.join(',')}){`);
    if (isMain) for (const g of this.priv) { const v = this.look(g.name); if (v.arr) this.line(v.zero); }
    this.open();
    this.stmts(f.body);
    this.line('}');
    this.seen.pop();
    this.env.pop();
    return { js, inputs, ret: f.ret };
  }
  stmts(list) { this.env.push({}); for (const s of list) this.stmt(s); this.env.pop(); }

  stmt(s) {
    if (s.text && s.s !== 'if' && s.s !== 'for' && s.s !== 'block') this.at = s.text; else if (s.c) this.at = s.s + ' ' + s.text;
    switch (s.s) {
      case 'block': this.stmts(s.body); return;
      case 'let': { const v = this.solid(this.expr(s.init), s.t); this.env.at(-1)[s.n] = { kind: 'value', v }; return; }
      case 'var': {
        const init = s.init ? this.solid(this.expr(s.init), s.t) : null;
        const v = this.declare(s.n, s.t ?? init.t, 'v_');
        this.env.at(-1)[s.n] = v;
        this.line(v.decl);
        if (init) this.store(v, v.t, v.c, init);
        return;
      }
      case 'set': {
        const ref = this.ref(s.target);
        let v = this.expr(s.v);
        if (s.op) v = this.binary(s.op, this.val(ref.t, ref.c, this.varying.has(ref.id)), v);
        this.store(ref, ref.t, ref.c, this.solid(v, ref.t));
        return;
      }
      case 'call': this.expr(s.call); return;
      case 'if': {
        const c = this.expr(s.c);
        const outer = this.control;
        this.control = outer || c.vary;
        const after = this.block, known = new Map(this.known);
        if (c.vary) after.alu++;
        this.keep(c.c);
        this.line(`if(${c.c[0]}){`); this.open(); this.stmts(s.a); this.seen.pop();
        const one = this.known; this.known = new Map(known);
        if (s.b) { this.line('}else{'); this.open(); this.stmts(s.b); this.seen.pop(); }
        this.line('}');
        for (const [k, v] of this.known) if (one.get(k) !== v) { this.known.delete(k); this.lose(v); } // two different values meet here
        for (const [k, v] of one) if (!this.known.has(k)) this.lose(v);
        this.block = after; // what follows runs as often as what came before (there is no early return in these shaders' main)
        this.control = outer;
        return;
      }
      case 'for': {
        this.env.push({});
        if (s.init) this.stmt(s.init);
        const after = this.block;
        const L = `L${this.n++}`;
        for (const x of this.written([...s.body, ...(s.step ? [s.step] : [])])) for (const k of [...this.known.keys()]) if (k === x || k.startsWith(x)) { this.lose(this.known.get(k)); this.known.delete(k); }
        this.line(`${L}:for(;;){`); this.open();
        const outer = this.control;
        if (s.c) { const c = this.expr(s.c); this.keep(c.c); this.line(`if(!${c.c[0]})break;`); this.block.alu++; if (c.vary) this.control = true; }
        this.line(`${L}b:{`);
        const saved = this.loop; this.loop = L;
        this.stmts(s.body);
        this.loop = saved;
        this.line('}');
        if (s.step) this.stmt(s.step);
        this.line('}');
        this.seen.pop();
        for (const v of this.known.values()) this.lose(v);
        this.known.clear();
        this.control = outer;
        this.block = after;
        this.env.pop();
        return;
      }
      case 'break': this.line(`break ${this.loop};`); return;
      case 'continue': this.line(`break ${this.loop}b;`); return;
      case 'discard': this.line('return null;'); return;
      case 'return': {
        if (!s.v) { this.line('return;'); return; }
        const v = this.solid(this.expr(s.v), this.fn.ret);
        this.keep(v.c);
        this.line(`return [${v.c.join(',')}];`);
        return;
      }
    }
    throw new Error('statement ' + s.s);
  }
  store(ref, t, c, v) {
    if (v.c.length !== c.length) throw new Error(`store ${JSON.stringify(t)} from ${JSON.stringify(v.t)}`);
    if ((v.vary || this.control) && ref.id && !this.varying.has(ref.id)) { this.varying.add(ref.id); this.changed = true; }
    this.line(c.map((x, i) => `${x}=${v.c[i]};`).join(''));
    for (let i = 0; i < c.length; i++) { if (/\[/.test(c[i])) this.keep([v.c[i]]); else this.known.set(c[i], v.c[i]); }
  }
  /** This value may be read later in a way that is not followed: it counts as used. */
  lose(x) { this.keep([x]); }
  /** JavaScript names of what these statements may write. */
  written(list, out = new Set()) {
    const base = (e) => (e.e === 'id' ? e.n : base(e.a));
    for (const s of list) {
      if (s.s === 'set') { const v = this.look(base(s.target)); if (v?.kind === 'var') for (const c of v.c) out.add(c); }
      if (s.body) this.written(s.body, out); if (s.a) this.written(s.a, out); if (s.b) this.written(s.b, out);
      if (s.init?.s) this.written([s.init], out); if (s.step) this.written([s.step], out);
    }
    return out;
  }
  ref(e) {
    if (e.e === 'id') { const v = this.look(e.n); if (v?.kind !== 'var') throw new Error('cannot write ' + e.n); return v; }
    if (e.e === 'dot') {
      const a = this.ref(e.a);
      if (a.t.k === 'struct') { let at = 0; for (const f of a.t.fields) { const n = count(f.t); if (f.name === e.f) return { t: f.t, c: a.c.slice(at, at + n), id: a.id && `${a.id}.${e.f}` }; at += n; } throw new Error('field ' + e.f); }
      const i = 'xyzw'.indexOf(e.f) >= 0 ? 'xyzw'.indexOf(e.f) : 'rgba'.indexOf(e.f);
      return { t: a.t.t, c: [a.c[i]], id: a.id };
    }
    if (e.e === 'at') {
      const a = this.ref(e.a);
      const i = this.solid(this.expr(e.i));
      const et = a.t.k === 'mat' ? vec(a.t.r, F) : a.t.t;
      const n = count(et);
      if (/^\d+$/.test(i.c[0])) return { t: et, c: a.c.slice(+i.c[0] * n, +i.c[0] * n + n), id: a.id };
      const m = /^(.*)\[(\d+)\]$/.exec(a.c[0]);
      if (!m) throw new Error('write to a place in ' + JSON.stringify(e.a));
      return { t: et, c: Array.from({ length: n }, (_, k) => `${m[1]}[${m[2]}+${i.c[0]}*${n}+${k}]`), id: a.id };
    }
    throw new Error('target ' + e.e);
  }

  /** Values with a real type; a number without one becomes a float or an integer. */
  solid(v, want) {
    let t = v.t;
    if (want && (t.k === 'af' || t.k === 'ai')) return this.val(want, v.c.map((c) => this.lit(c, want)), v.vary);
    if (want && t.k === 'vec' && (t.t.k === 'af' || t.t.k === 'ai')) return this.val(want, v.c.map((c) => this.lit(c, want.t)), v.vary);
    if (t.k === 'af') return this.val(F, v.c.map((c) => this.lit(c, F)), v.vary);
    if (t.k === 'ai') return this.val(I, v.c, v.vary);
    if (t.k === 'vec' && t.t.k === 'af') return this.val(vec(t.n, F), v.c.map((c) => this.lit(c, F)), v.vary);
    if (t.k === 'vec' && t.t.k === 'ai') return this.val(vec(t.n, I), v.c, v.vary);
    return v;
  }
  lit(c, t) { const x = Number(c); if (Number.isNaN(x)) return t.k === 'f32' ? `fr(${c})` : c; return t.k === 'f32' ? String(FR(x)) : String(x); }

  expr(e) {
    switch (e.e) {
      case 'num': {
        const m = /^(0[xX][0-9a-fA-F]+|[\d.eE+-]+)([iufh]?)$/.exec(e.v);
        const x = Number(m[1]);
        const isInt = /^(0[xX][0-9a-fA-F]+|\d+)$/.test(m[1]);
        const t = m[2] === 'u' ? U : m[2] === 'i' ? I : m[2] === 'f' ? F : isInt ? AI : AF;
        return this.val(t, [String(t === F ? FR(x) : x)], false);
      }
      case 'bool': return this.val(B, [String(e.v)], false);
      case 'id': {
        const v = this.look(e.n);
        if (!v) throw new Error('unknown name ' + e.n);
        if (v.kind === 'value') return v.v;
        if (v.kind === 'var') {
          const vary = this.varying.has(v.id) || (v.t.k === 'struct' && [...this.varying].some((x) => x.startsWith(v.id + '.')));
          if (count(v.t) > 32) return { t: v.t, c: v.c, vary, live: true };
          return this.val(v.t, v.c.map((c) => this.known.get(c) ?? this.fresh(c)), vary);
        }
        if (v.kind === 'buffer') return { t: v.t, buf: v.js, at: '0', vary: false };
        return { t: v.t, handle: v.js, vary: false, name: e.n };
      }
      case 'dot': return this.member(this.expr(e.a), e.f);
      case 'at': return this.index(this.expr(e.a), this.solid(this.expr(e.i)));
      case 'neg': { const a = this.expr(e.a); const u = elem(a.t); return this.val(a.t, a.c.map((c) => (Number.isNaN(Number(c)) ? this.hold(u.k === 'i32' ? `(-${c})|0` : `-${c}`) : String(-Number(c)))), a.vary); }
      case 'not': { const a = this.expr(e.a); return this.val(a.t, a.c.map((c) => this.hold(`!${c}`)), a.vary); }
      case 'inv': { const a = this.expr(e.a); return this.val(a.t, a.c.map((c) => this.hold(elem(a.t).k === 'u32' ? `(~${c})>>>0` : `~${c}`)), a.vary); }
      case 'bin': return this.binary(e.op, this.expr(e.a), this.expr(e.b));
      case 'make': return this.construct(e.t, e.args.map((a) => this.expr(a)));
      case 'bitcast': { const a = this.solid(this.expr(e.args[0])); const from = elem(a.t).k, to = elem(e.t).k; return this.val(e.t, a.c.map((c) => this.hold(`X.cast(${c},"${from}","${to}")`)), a.vary); }
      case 'call': return this.call(e.n, e.args);
    }
    throw new Error('expression ' + e.e);
  }
  load(v) {
    if (v.buf === undefined) return v;
    const c = [];
    const walk = (t, at) => {
      if (isScalar(t)) c.push(this.hold(`${v.buf}.${t.k === 'f32' ? 'f' : t.k === 'i32' ? 'i' : 'u'}[(${v.at})/4+${at / 4}]`));
      else if (t.k === 'vec') for (let i = 0; i < t.n; i++) walk(t.t, at + i * 4);
      else if (t.k === 'mat') { const s = up(t.r * 4, align(t)); for (let i = 0; i < t.c; i++) for (let j = 0; j < t.r; j++) walk(F, at + i * s + j * 4); }
      else if (t.k === 'struct') { size(t); for (const f of t.fields) walk(f.t, at + f.at); }
      else if (t.k === 'array') { const s = up(size(t.t), align(t.t)); for (let i = 0; i < t.n; i++) walk(t.t, at + i * s); }
    };
    walk(v.t, 0);
    return this.val(v.t, c, v.vary);
  }
  member(a, f) {
    if (a.t.k === 'struct') {
      if (a.buf !== undefined) { size(a.t); const x = a.t.fields.find((y) => y.name === f); if (!x) throw new Error('field ' + f); const r = { t: x.t, buf: a.buf, at: `${a.at}+${x.at}`, vary: a.vary }; return isScalar(x.t) || x.t.k === 'vec' ? this.load(r) : r; }
      let at = 0;
      for (const x of a.t.fields) { const n = count(x.t); if (x.name === f) return this.val(x.t, a.c.slice(at, at + n), a.vary); at += n; }
      throw new Error('field ' + f);
    }
    a = this.load(a);
    const idx = [...f].map((ch) => { const i = 'xyzw'.indexOf(ch); return i >= 0 ? i : 'rgba'.indexOf(ch); });
    const c = idx.map((i) => a.c[i]);
    if (c.some((x) => x === undefined)) throw new Error(`.${f} of ${JSON.stringify(a.t)}`);
    return this.val(c.length === 1 ? a.t.t : vec(c.length, a.t.t), c, a.vary);
  }
  index(a, i) {
    const vary = a.vary || i.vary;
    if (a.buf !== undefined) {
      const et = a.t.k === 'mat' ? vec(a.t.r, F) : a.t.t;
      const s = a.t.k === 'mat' ? up(a.t.r * 4, align(a.t)) : a.t.k === 'vec' ? 4 : up(size(et), align(et));
      const r = { t: et, buf: a.buf, at: `${a.at}+${i.c[0]}*${s}`, vary };
      return isScalar(et) || et.k === 'vec' || et.k === 'mat' ? this.load(r) : r;
    }
    const et = a.t.k === 'mat' ? vec(a.t.r, F) : a.t.t;
    const n = count(et);
    if (/^\d+$/.test(i.c[0])) return this.val(et, a.c.slice(+i.c[0] * n, +i.c[0] * n + n), a.vary);
    const m = a.live && /^(.*)\[(\d+)\]$/.exec(a.c[0]);
    if (m) return this.val(et, Array.from({ length: n }, (_, k) => this.hold(`${m[1]}[${m[2]}+${i.c[0]}*${n}+${k}]`)), vary);
    const all = this.hold(`[${a.c.join(',')}]`);
    return this.val(et, Array.from({ length: n }, (_, k) => this.hold(`${all}[${i.c[0]}*${n}+${k}]`)), vary);
  }

  convert(c, from, to, vary = true) {
    if (from.k === to.k) return c;
    if (from.k === 'af' || from.k === 'ai') return to.k === 'bool' ? String(!!Number(c)) : to.k === 'u32' ? String(Number(c) >>> 0) : this.lit(c, to);
    if (to.k === 'f32') return this.H(from.k === 'bool' ? `(${c}?1:0)` : `fr(${c})`, 1, 0, vary);
    if (to.k === 'i32') return this.H(from.k === 'f32' ? `toI(${c})` : from.k === 'bool' ? `(${c}?1:0)` : `(${c}|0)`, 1, 0, vary);
    if (to.k === 'u32') return this.H(from.k === 'f32' ? `toU(${c})` : from.k === 'bool' ? `(${c}?1:0)` : `(${c}>>>0)`, 1, 0, vary);
    if (to.k === 'bool') return this.H(`(${c}!==0)`, 1, 0, vary);
    throw new Error(`${from.k} to ${to.k}`, 1, 0, vary);
  }
  construct(t, args) {
    args = args.map((a) => this.load(a));
    const vary = args.some((a) => a.vary);
    if (isScalar(t)) {
      if (args.length === 0) return this.val(t, [t.k === 'bool' ? 'false' : '0'], false);
      const from = elem(args[0].t);
      return this.val(t, [this.convert(args[0].c[0], from, t, vary)], vary);
    }
    if (t.k === 'vec') {
      let et = t.t;
      if (!et) { et = elem(args.find((a) => !['af', 'ai'].includes(elem(a.t).k))?.t ?? args[0].t); if (et.k === 'af') et = F; if (et.k === 'ai') et = I; }
      const flat = [];
      for (const a of args) for (const c of a.c) flat.push([c, elem(a.t)]);
      const out = flat.map(([c, from]) => this.convert(c, from, et, vary));
      if (out.length <= 1) { const one = out[0] ?? '0'; while (out.length < t.n) out.push(one); }
      if (out.length !== t.n) throw new Error(`vec${t.n} of ${out.length}`);
      return this.val(vec(t.n, et), out, vary);
    }
    if (t.k === 'mat') { const c = args.flatMap((a) => a.c.map((x) => this.convert(x, elem(a.t), F))); if (c.length !== t.c * t.r) throw new Error('matrix'); return this.val(t, c, vary); }
    if (t.k === 'array') { const tt = t.t ? t : { k: 'array', t: args[0].t, n: args.length }; return this.val(tt, args.flatMap((a) => this.solid(a, tt.t).c), vary); }
    if (t.k === 'struct') return this.val(t, args.length ? args.flatMap((a, i) => this.solid(a, t.fields[i].t).c) : Array(count(t)).fill('0'), vary);
    throw new Error('make ' + t.k);
  }
  /** Brings two operands to one type: scalars spread over vectors, numbers without a type take the other's. */
  pair(a, b) {
    a = this.load(a); b = this.load(b);
    const ea = elem(a.t), eb = elem(b.t);
    const abs = (t) => t.k === 'af' || t.k === 'ai';
    const et = abs(ea) ? (abs(eb) ? (ea.k === 'af' || eb.k === 'af' ? AF : AI) : eb) : ea;
    if (!abs(ea) && !abs(eb) && ea.k !== eb.k) throw new Error(`types ${ea.k} and ${eb.k}`);
    const n = Math.max(a.c.length, b.c.length);
    const fix = (v, from) => { const c = v.c.map((x) => (from.k === et.k || !abs(from) ? x : this.lit(x, et.k === 'af' ? { k: 'f64' } : et))); return c.length === n ? c : Array(n).fill(c[0]); };
    return { et, n, t: n === 1 ? et : vec(n, et), a: fix(a, ea), b: fix(b, eb), vary: a.vary || b.vary, va: a.vary, vb: b.vary, abs: abs(et) };
  }
  binary(op, a, b) {
    if ((op === '*') && (a.t.k === 'mat' || b.t.k === 'mat')) return this.matmul(this.load(a), this.load(b));
    if (op === '<<' || op === '>>') {
      a = this.solid(this.load(a)); b = this.load(b);
      const u = elem(a.t).k === 'u32';
      return this.val(a.t, a.c.map((c, i) => { const s = b.c[i] ?? b.c[0]; return this.H(op === '<<' ? (u ? `(${c}<<${s})>>>0` : `${c}<<${s}`) : (u ? `${c}>>>${s}` : `${c}>>${s}`), 1, 0, a.vary || b.vary); }), a.vary || b.vary);
    }
    if (op === '&&' || op === '||') return this.val(B, [this.H(`${a.c[0]}${op}${b.c[0]}`, 1, 0, a.vary || b.vary)], a.vary || b.vary);
    if (a.t.k === 'mat') { a = this.load(a); b = this.load(b); return this.val(a.t, a.c.map((c, i) => this.hold(`fr(${c}${op}${b.c[i]})`)), a.vary || b.vary); }
    const q = this.pair(a, b);
    if (q.abs && q.a.every((x) => !Number.isNaN(Number(x))) && q.b.every((x) => !Number.isNaN(Number(x))) && '+-*/'.includes(op)) {
      const f = { '+': (x, y) => x + y, '-': (x, y) => x - y, '*': (x, y) => x * y, '/': (x, y) => (q.et.k === 'ai' ? Math.trunc(x / y) : x / y) }[op];
      return this.val(q.t, q.a.map((x, i) => String(f(Number(x), Number(q.b[i])))), false);
    }
    const compare = ['==', '!=', '<', '>', '<=', '>='].includes(op);
    let alu = 1, em = 0;
    // Dividing by a number is a multiplication; dividing by a uniform costs one slow operation per draw and a multiplication here.
    if (op === '/' && q.et.k === 'f32' && q.vb) em = 1;
    if (op === '*' && (q.et.k === 'u32' || q.et.k === 'i32')) alu = 2;
    const js = (x, y) => {
      if (compare) return `${x}${op === '==' ? '===' : op === '!=' ? '!==' : op}${y}`;
      if (q.et.k === 'u32') return op === '*' ? `Math.imul(${x},${y})>>>0` : op === '/' ? `(${x}/${y})>>>0` : `(${x}${op}${y})>>>0`;
      if (q.et.k === 'i32' || q.et.k === 'ai') return op === '*' ? `Math.imul(${x},${y})` : op === '/' ? `(${x}/${y})|0` : `(${x}${op}${y})|0`;
      if (q.et.k === 'bool') return op === '&' ? `(${x}&&${y})` : `(${x}||${y})`;
      return `fr(${x}${op}${/^-/.test(y) ? `(${y})` : y})`;
    };
    const t = compare ? (q.n === 1 ? B : vec(q.n, B)) : q.t;
    return this.val(t, q.a.map((x, i) => this.H(js(x, q.b[i]), alu, em && q.b.indexOf(q.b[i]) === i ? 1 : 0, q.vary)), q.vary);
  }
  matmul(a, b) {
    const vary = a.vary || b.vary;
    const sum = (list) => { let s = `fr(${list[0][0]}*${list[0][1]})`; for (const [x, y] of list.slice(1)) s = `fr(${s}+fr(${x}*${y}))`; return this.H(s, list.length, 0, vary); };
    if (a.t.k === 'mat' && b.t.k === 'vec') return this.val(vec(a.t.r, F), Array.from({ length: a.t.r }, (_, r) => sum(Array.from({ length: a.t.c }, (_, c) => [a.c[c * a.t.r + r], b.c[c]]))), vary);
    if (a.t.k === 'vec' && b.t.k === 'mat') return this.val(vec(b.t.c, F), Array.from({ length: b.t.c }, (_, c) => sum(Array.from({ length: b.t.r }, (_, r) => [a.c[r], b.c[c * b.t.r + r]]))), vary);
    if (a.t.k === 'mat' && b.t.k === 'mat') return this.val({ k: 'mat', c: b.t.c, r: a.t.r, t: F }, Array.from({ length: b.t.c * a.t.r }, (_, i) => { const c = Math.floor(i / a.t.r), r = i % a.t.r; return sum(Array.from({ length: a.t.c }, (_, k) => [a.c[k * a.t.r + r], b.c[c * b.t.r + k]])); }), vary);
    const m = a.t.k === 'mat' ? a : b, s = m === a ? b : a;
    return this.val(m.t, m.c.map((c) => this.H(`fr(${c}*${s.c[0]})`, 1, 0, vary)), vary);
  }

  call(n, argsE) {
    if (this.p.fns[n]) {
      const f = this.p.fns[n];
      const args = argsE.map((a, i) => this.solid(this.load(this.expr(a)), f.params[i].t));
      this.make(n);
      this.keep(args.flatMap((a) => a.c));
      const c = args.flatMap((a) => a.c).join(',');
      const vary = args.some((a) => a.vary) || true;
      if (!f.ret) { this.line(`f_${n}(${c});`); return this.val(B, ['false'], false); }
      const r = this.hold(`f_${n}(${c})`);
      return this.val(f.ret, Array.from({ length: count(f.ret) }, (_, i) => this.hold(`${r}[${i}]`)), vary);
    }
    if (/^texture/.test(n)) return this.tex(n, argsE.map((a) => this.expr(a)));
    let a = argsE.map((x) => this.load(this.expr(x)));
    const vary = a.some((x) => x.vary);
    // Spread every argument over the widest one and give numbers the others' type.
    const widen = (list) => {
      const known = list.find((x) => !['af', 'ai'].includes(elem(x.t).k) && elem(x.t).k !== 'bool');
      const et = known ? elem(known.t) : F;
      const m = Math.max(...list.map((x) => x.c.length));
      return list.map((x) => { const s = elem(x.t).k === 'bool' ? x : this.solid(x, x.c.length === 1 ? et : vec(x.c.length, et)); return s.c.length === m ? s : { ...s, c: Array(m).fill(s.c[0]), t: vec(m, elem(s.t)) }; });
    };
    const each = (fn, alu, em, T) => { a = widen(a); const m = a[0].c.length; const et = T ?? elem(a[0].t); return this.val(m === 1 ? et : vec(m, et), Array.from({ length: m }, (_, i) => this.H(fn(...a.map((x) => x.c[i])), alu, em, vary)), vary); };
    const flt = (fn, alu, em) => each((...x) => `fr(${fn(...x)})`, alu, em);
    const isF = () => a.every((x) => ['f32', 'af', 'ai', 'bool'].includes(elem(x.t).k));
    const dotOf = (x, y) => { let s = `fr(${x[0]}*${y[0]})`; for (let i = 1; i < x.length; i++) s = `fr(${s}+fr(${x[i]}*${y[i]}))`; return s; };
    switch (n) {
      case 'abs': return each((x) => `Math.abs(${x})`, 0, 0);
      case 'min': return each((x, y) => `(${y}<${x}?${y}:${x})`, 1, 0);
      case 'max': return each((x, y) => `(${x}<${y}?${y}:${x})`, 1, 0);
      case 'clamp': return each((x, lo, hi) => `Math.min(Math.max(${x},${lo}),${hi})`, a[1].c.every((x) => Number(x) === 0) && a[2].c.every((x) => Number(x) === 1) ? 0 : 2, 0); // to 0..1 comes free with the operation before
      case 'saturate': return each((x) => `Math.min(Math.max(${x},0),1)`, 0, 0);
      case 'mix': return each((x, y, t) => `fr(fr(${x}*fr(1-${t}))+fr(${y}*${t}))`, 2, 0);
      case 'step': return each((e, x) => `(${x}>=${e}?1:0)`, 1, 0);
      case 'select': { const [f, t, c] = a; const w = widen([f, t]); return this.val(w[0].t, w[0].c.map((x, i) => this.H(`(${c.c[i] ?? c.c[0]}?${w[1].c[i]}:${x})`, 1, 0, vary)), vary); }
      case 'smoothstep': {
        a = widen(a); const [lo, hi, x] = a;
        const edges = lo.vary || hi.vary;
        return this.val(a[2].t, x.c.map((v, i) => { const s = this.H(`Math.min(Math.max(fr(fr(${v}-${lo.c[i]})/fr(${hi.c[i]}-${lo.c[i]})),0),1)`, edges ? 3 : 2, edges ? 1 : 0, vary); return this.H(`fr(fr(${s}*${s})*fr(3-fr(2*${s})))`, 3, 0, vary); }), vary);
      }
      case 'floor': return each((x) => `Math.floor(${x})`, 1, 0);
      case 'ceil': return each((x) => `Math.ceil(${x})`, 1, 0);
      case 'round': return each((x) => `rnd(${x})`, 1, 0);
      case 'trunc': return each((x) => `Math.trunc(${x})`, 1, 0);
      case 'fract': return flt((x) => `${x}-Math.floor(${x})`, 1, 0);
      case 'sign': return each((x) => `Math.sign(${x})`, 2, 0);
      case 'sqrt': return flt((x) => `Math.sqrt(${x})`, 0, 1);
      case 'inverseSqrt': return flt((x) => `1/Math.sqrt(${x})`, 0, 1);
      case 'exp': return flt((x) => `Math.exp(${x})`, 1, 1);
      case 'exp2': return flt((x) => `2**${x}`.replace(/\*\*(-.*)$/, '**($1)'), 0, 1);
      case 'log': return flt((x) => `Math.log(${x})`, 1, 1);
      case 'log2': return flt((x) => `Math.log2(${x})`, 0, 1);
      case 'pow': return flt((x, y) => `(${x})**(${y})`, 1, 2);
      case 'sin': return flt((x) => `Math.sin(${x})`, 1, 1);
      case 'cos': return flt((x) => `Math.cos(${x})`, 1, 1);
      case 'tan': return flt((x) => `Math.tan(${x})`, 2, 3);
      case 'tanh': return flt((x) => `Math.tanh(${x})`, 4, 3);
      case 'atan': return flt((x) => `Math.atan(${x})`, 9, 1);
      case 'atan2': return flt((y, x) => `Math.atan2(${y},${x})`, 14, 1);
      case 'acos': return flt((x) => `Math.acos(${x})`, 8, 1);
      case 'asin': return flt((x) => `Math.asin(${x})`, 8, 1);
      case 'fma': return flt((x, y, z) => `${x}*${y}+${z}`, 1, 0);
      case 'pack2x16float': return this.val(U, [this.H(`X.pack(${a[0].c[0]},${a[0].c[1]})`, 2, 0, vary)], vary);
      case 'unpack2x16float': return this.val(vec(2, F), [0, 1].map((i) => this.H(`X.unpack(${a[0].c[0]},${i})`, 1, 0, vary)), vary);
      case 'any': return this.val(B, [this.hold(a[0].c.join('||'))], vary);
      case 'all': return this.val(B, [this.hold(a[0].c.join('&&'))], vary);
      case 'dot': { a = widen(a); const m = a[0].c.length; return this.val(elem(a[0].t), [this.H(dotOf(a[0].c, a[1].c), m, 0, vary)], vary); }
      case 'length': { a = widen(a); const m = a[0].c.length; if (m === 1) return this.val(F, [this.hold(`Math.abs(${a[0].c[0]})`)], vary); return this.val(F, [this.H(`fr(Math.sqrt(${dotOf(a[0].c, a[0].c)}))`, m, 1, vary)], vary); }
      case 'distance': { a = widen(a); const d = a[0].c.map((c, i) => this.H(`fr(${c}-${a[1].c[i]})`, 1, 0, vary)); return this.val(F, [this.H(`fr(Math.sqrt(${dotOf(d, d)}))`, d.length, 1, vary)], vary); }
      case 'normalize': { a = widen(a); const m = a[0].c.length; const l = this.H(`fr(Math.sqrt(${dotOf(a[0].c, a[0].c)}))`, m, 1, vary); return this.val(a[0].t, a[0].c.map((c) => this.H(`fr(${c}/${l})`, 1, 0, vary)), vary); }
      case 'cross': { a = widen(a); const [x, y] = a.map((v) => v.c); const k = (i, j) => this.H(`fr(fr(${x[i]}*${y[j]})-fr(${x[j]}*${y[i]}))`, 2, 0, vary); return this.val(a[0].t, [k(1, 2), k(2, 0), k(0, 1)], vary); }
    }
    throw new Error('function ' + n + (isF() ? '' : ''));
  }
  tex(n, a) {
    const T = a[0];
    if (n === 'textureDimensions') { this.block.size++; const w = this.hold(`${T.handle}.width(${a[1] ? this.solid(a[1]).c[0] : 0})`), h = this.hold(`${T.handle}.height(${a[1] ? this.solid(a[1]).c[0] : 0})`); return this.val(vec(2, U), [w, h], false); }
    if (n === 'textureNumLevels') { this.block.size++; return this.val(U, [this.hold(`${T.handle}.levels.length`)], false); }
    const read = (vary) => [0, 1, 2, 3].map((i) => { const t = this.tmp(); this.line(`const ${t}=R[${i}];`); this.ops.set(t, { block: this.block, alu: 0, em: 0, vary, args: [], js: 'R' }); return t; });
    const four = (vary) => { const c = read(vary); return T.t.depth ? this.val(F, [c[0]], vary) : this.val(vec(4, T.t.of), c, vary); };
    // A read at a fixed place still goes through the sampler for every group of pixels: count it as one read here.
    if (n === 'textureLoad') { const p = this.solid(this.load(a[1])); const l = this.solid(this.load(a[2])); this.block.load++; this.keep(p.c); this.line(`X.load(${T.handle},${p.c[0]},${p.c[1]},${l.c[0]});`); return four(p.vary || this.o.loadsVary !== false); }
    if (n === 'textureSample' || n === 'textureSampleLevel') {
      const s = a[1], p = this.solid(this.load(a[2]));
      this.block.sample++;
      const l = n === 'textureSample' ? '-1' : this.solid(this.load(a[3]), F).c[0];
      this.keep([...p.c, l]); this.line(`X.sample(${T.handle},${s.handle},${p.c[0]},${p.c[1]},${l});`);
      return four(true);
    }
    if (n === 'textureGather') {
      const c = Number(a[0].t.k === 'ai' ? a[0].c[0] : 0); const [tt, s, p] = a[0].handle ? [a[0], a[1], this.solid(this.load(a[2]))] : [a[1], a[2], this.solid(this.load(a[3]))];
      this.block.sample++; this.keep(p.c);
      this.line(`X.gather(${tt.handle},${s.handle},${p.c[0]},${p.c[1]},${c});`);
      const v = read(true);
      return this.val(vec(4, F), v, true);
    }
    throw new Error('texture function ' + n);
  }
}

const HELP = `
const fr=Math.fround;
const toI=(x)=>x!==x?0:x<=-2147483648?-2147483648:x>=2147483647?2147483647:Math.trunc(x);
const toU=(x)=>x!==x?0:x<=0?0:x>=4294967295?4294967295:Math.trunc(x);
const rnd=(x)=>{const f=Math.floor(x);const d=x-f;return d<0.5?f:d>0.5?f+1:(f%2===0?f:f+1);};
`;

const cache = new Map();
export function compile(code, stage) {
  const key = stage + code;
  if (cache.has(key)) return cache.get(key);
  let varying = new Set(), made, maker;
  for (let round = 0; round < 12; round++) {
    const prog = new Parser(code).program();
    maker = new Maker(prog, { varying });
    made = maker.program(stage);
    if (!maker.changed) break;
    varying = maker.varying;
  }
  const result = { js: made.js, main: made.main, uniforms: made.uniforms, blocks: maker.blocks, lines: maker.lines ?? new Map(), structs: maker.p.structs, factory: new Function('X', 'N', HELP + made.js) };
  cache.set(key, result);
  return result;
}
export { count as components, size as byteSize };

/**
 * A2-4: reads the program and finds the database calls where it is not evident which company the
 * rows belong to. A call is evident when its filter names the owner (or a value taken from a row
 * found that way), or when the same id was checked before with the company, in the same function.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';

const OPERATIONS = new Set([
  ...['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany'],
  ...['count', 'aggregate', 'groupBy', 'update', 'updateMany', 'updateManyAndReturn'],
  ...['delete', 'deleteMany', 'upsert'],
]);
/** A name that says whose the rows are: orgId, tenantId, granteeOrgId, orgId_year, tenant_id… */
const OWNER = /(^|[a-z_])(tenant_?id|org_?id)($|[A-Z_])/i;
/** Who acts, with the company they act for. */
const ACTOR = /^(actor|principal|auth|access|ctx|context|owner|reach|who)$/;

export type UnfilteredCall = { key: string; line: number; where: string };

type FunctionNode = ts.Node & { name?: ts.Node; body?: ts.Node };

export function scanSource(file: string, text: string, models: ReadonlySet<string>) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: UnfilteredCall[] = [];
  let calls = 0;
  const walk = (n: ts.Node, visit: (n: ts.Node) => void) => {
    visit(n);
    n.forEachChild((c) => walk(c, visit));
  };
  /** Where a name gets its value: declarations, loops, functions, with the part they are seen in. */
  const values: Array<{ name: string; scope: ts.Node; from: ts.Node }> = [];
  const blockOf = (n: ts.Node): ts.Node => {
    let p = n.parent;
    while (!ts.isBlock(p) && !ts.isSourceFile(p) && !ts.isForOfStatement(p)) p = p.parent;
    return p;
  };
  walk(sf, (n) => {
    if (ts.isVariableDeclaration(n)) {
      const loop = n.parent.parent;
      const from = n.initializer ?? (ts.isForOfStatement(loop) ? loop.expression : undefined);
      if (!from) return;
      walk(n.name, (x) => {
        if (ts.isIdentifier(x)) values.push({ name: x.text, scope: blockOf(n), from });
      });
    }
    if (ts.isFunctionDeclaration(n) && n.name && n.body)
      values.push({ name: n.name.text, scope: blockOf(n), from: n.body });
  });
  const inside = (n: ts.Node, scope: ts.Node) => n.pos >= scope.pos && n.end <= scope.end;

  const saysOwner = (n: ts.Node, seen = new Set<ts.Node>()): boolean => {
    let yes = false;
    walk(n, (x) => {
      if (yes || !ts.isIdentifier(x)) return;
      if (OWNER.test(x.text)) {
        yes = true;
        return;
      }
      if (ts.isPropertyAccessExpression(x.parent) && x.parent.name === x) return;
      if (ts.isPropertyAssignment(x.parent) && x.parent.name === x) return;
      for (const v of values) {
        if (v.name !== x.text || !inside(x, v.scope) || seen.has(v.from) || inside(x, v.from))
          continue;
        seen.add(v.from);
        if (saysOwner(v.from, seen)) yes = true;
      }
    });
    return yes;
  };
  const whereOf = (call: ts.CallExpression): ts.Node | undefined => {
    const arg = call.arguments[0];
    if (!arg || !ts.isObjectLiteralExpression(arg)) return arg;
    for (const p of arg.properties) {
      if (p.name?.getText(sf) !== 'where') continue;
      return ts.isPropertyAssignment(p) ? p.initializer : p;
    }
    return undefined;
  };
  const functionsAround = (n: ts.Node) => {
    const around: FunctionNode[] = [];
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent)
      if (ts.isFunctionLike(p)) around.push(p);
    return around;
  };
  /** Before this call, the same function gave one of these ids to a check with the company. */
  const checkedBefore = (n: ts.Node, where: ts.Node): boolean => {
    const ids = new Set<string>();
    walk(where, (x) => {
      if (ts.isPropertyAssignment(x) && !ts.isObjectLiteralExpression(x.initializer))
        ids.add(x.initializer.getText(sf));
      if (ts.isShorthandPropertyAssignment(x)) ids.add(x.name.text);
    });
    const outer = functionsAround(n).at(-1);
    let yes = false;
    if (outer)
      walk(outer, (x) => {
        if (yes || x.end >= n.pos) return;
        const parts = ts.isCallExpression(x)
          ? [...x.arguments]
          : ts.isTaggedTemplateExpression(x)
            ? [x.template]
            : [];
        if (parts.length === 0) return;
        let who = false;
        let same = false;
        for (const part of parts)
          walk(part, (y) => {
            if (ts.isIdentifier(y) && (OWNER.test(y.text) || ACTOR.test(y.text))) who = true;
            if (ts.isExpression(y) && ids.has(y.getText(sf))) same = true;
            if (ts.isShorthandPropertyAssignment(y) && ids.has(y.name.text)) same = true;
          });
        if (who && same) yes = true;
      });
    return yes;
  };

  walk(sf, (n) => {
    const name = () => {
      const named = functionsAround(n).find((f) => f.name) ?? undefined;
      return named?.name?.getText(sf) ?? '-';
    };
    const report = (what: string, where: string) =>
      found.push({
        key: `${file} ${name()} ${what}`,
        line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1,
        where: where.replace(/\s+/g, ' ').slice(0, 160),
      });
    if (
      ts.isTaggedTemplateExpression(n) &&
      /\$(query|execute)Raw$/.test(n.tag.getText(sf).replace(/<[\s\S]*$/, ''))
    ) {
      calls++;
      const sql = n.template.getText(sf);
      if (!/(tenant_id|org_id)/.test(sql) && !saysOwner(n.template)) report('raw', sql);
      return;
    }
    if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return;
    const operation = n.expression.name.text;
    if (/^\$(query|execute)Raw/.test(operation)) {
      calls++;
      if (!saysOwner(n)) report('raw', n.getText(sf));
      return;
    }
    const model = n.expression.expression;
    if (!OPERATIONS.has(operation) || !ts.isPropertyAccessExpression(model)) return;
    if (!models.has(model.name.text)) return;
    calls++;
    const where = whereOf(n);
    if (where && (saysOwner(where) || checkedBefore(n, where))) return;
    report(`${model.name.text}.${operation}`, where?.getText(sf) ?? 'no filter');
  });
  return { calls, found };
}

export function modelNames(root: string): Set<string> {
  const schema = readFileSync(path.join(root, 'prisma', 'schema.prisma'), 'utf8');
  return new Set(
    [...schema.matchAll(/^model (\w+) \{/gm)].map((m) => m[1][0].toLowerCase() + m[1].slice(1)),
  );
}

export function scanProgram(root: string) {
  const models = modelNames(root);
  const found: UnfilteredCall[] = [];
  let calls = 0;
  for (const name of readdirSync(path.join(root, 'src'), { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.ts')) continue;
    const file = name.replaceAll('\\', '/');
    const one = scanSource(file, readFileSync(path.join(root, 'src', name), 'utf8'), models);
    calls += one.calls;
    found.push(...one.found);
  }
  return { calls, found };
}

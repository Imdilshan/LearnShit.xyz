/**
 * AlgoLens C++ Transpiler (Phase 2)
 *
 * Lightweight, line-preserving transpiler that converts common algorithmic C++
 * (e.g. LeetCode solutions, competitive programming loops, vectors, sorting)
 * into instrumentable JavaScript while keeping line numbers 1:1 for synchronized
 * Monaco code gutter highlighting and trace stepping.
 */

export interface TranspileResult {
  code: string;
  entryPoint?: string;
  isClassSolution: boolean;
  methodName?: string;
}

export function isLineIncomplete(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('//')) return false;
  if (trimmed.startsWith('/*') && trimmed.endsWith('*/')) return false;
  if (/^\s*#/.test(trimmed)) return trimmed.endsWith('\\');
  if (/^\s*(public|private|protected)\s*:/.test(trimmed)) return false;
  if (/^\s*case\b.*:/.test(trimmed) || /^\s*default\s*:/.test(trimmed)) return false;

  // Track delimiters
  let depthParen = 0;
  let depthBracket = 0;
  let depthAngle = 0;
  let inTemplate = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '(') depthParen++;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === '<') {
      const prev = trimmed.slice(0, i);
      if (
        /\b(?:vector|unordered_map|map|unordered_set|set|pair|queue|priority_queue|stack|deque|list|array)\s*$/.test(
          prev,
        )
      ) {
        inTemplate = true;
        depthAngle++;
      } else if (inTemplate) {
        depthAngle++;
      }
    } else if (ch === '>') {
      if (inTemplate && depthAngle > 0) {
        depthAngle--;
        if (depthAngle === 0) inTemplate = false;
      }
    }
  }

  if (depthParen > 0 || depthBracket > 0 || depthAngle > 0) return true;

  // Ends with continuation operator
  if (/(?:[,.]|->|[=+\-*/%&|^]|!=|==|<=|>=|&&|\|\||<<|>>)\s*$/.test(trimmed)) {
    return true;
  }

  // Complete statement endings
  if (/[;{}]$/.test(trimmed)) return false;

  // if (...), for (...), while (...) with balanced parens
  if (/^\s*(?:if|for|while|switch)\s*\(.*\)\s*$/.test(trimmed)) {
    return false;
  }

  return true;
}

function splitCoutTokens(raw: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inString: string | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      current += ch;
      if (ch === inString && raw[i - 1] !== '\\') inString = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
      current += ch;
      continue;
    }
    if (ch === '(' || ch === '{' || ch === '[') depth++;
    else if (ch === ')' || ch === '}' || ch === ']') depth = Math.max(0, depth - 1);

    if (depth === 0 && ch === '<' && raw[i + 1] === '<') {
      if (current.trim()) parts.push(current.trim());
      current = '';
      i++; // skip next '<'
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function findMatchingDelim(str: string, openIdx: number, openCh = '(', closeCh = ')'): number {
  let depth = 0;
  let inString: string | null = null;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (inString) {
      if (ch === inString && str[i - 1] !== '\\') inString = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
      continue;
    }
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevelArgs(raw: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inString: string | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      current += ch;
      if (ch === inString && raw[i - 1] !== '\\') inString = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
      current += ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() || parts.length > 0) parts.push(current.trim());
  return parts;
}

interface ParsedStlIterator {
  container: string;
  kind: 'begin' | 'rbegin' | 'end' | 'rend';
  offset: string | null;
  negOffset: string | null;
}

function parseStlIterator(rawExpr: string): ParsedStlIterator | null {
  const s = rawExpr.trim();
  // Free-function form: begin(container) [+ offset] or end(container) [- offset]
  const freeMatch = s.match(/^(r?begin|r?end)\s*\(/);
  if (freeMatch) {
    const kind = freeMatch[1] as ParsedStlIterator['kind'];
    const openIdx = s.indexOf('(');
    const closeIdx = findMatchingDelim(s, openIdx);
    if (closeIdx !== -1) {
      const container = s.slice(openIdx + 1, closeIdx).trim();
      const rest = s.slice(closeIdx + 1).trim();
      if (!rest) return { container, kind, offset: null, negOffset: null };
      if (rest.startsWith('+')) return { container, kind, offset: rest.slice(1).trim(), negOffset: null };
      if (rest.startsWith('-') && !rest.startsWith('--')) {
        return { container, kind, offset: null, negOffset: rest.slice(1).trim() };
      }
    }
  }

  // Method form: container.begin() [+ offset] or container.end() [- offset]
  const methodRegex = /\.(r?begin|r?end)\s*\(\s*\)/g;
  let lastMatch: RegExpExecArray | null = null;
  let m: RegExpExecArray | null;
  while ((m = methodRegex.exec(s)) !== null) {
    lastMatch = m;
  }
  if (lastMatch && lastMatch.index > 0) {
    const container = s.slice(0, lastMatch.index).trim();
    const kind = lastMatch[1] as ParsedStlIterator['kind'];
    const rest = s.slice(lastMatch.index + lastMatch[0].length).trim();
    if (!rest) return { container, kind, offset: null, negOffset: null };
    if (rest.startsWith('+')) return { container, kind, offset: rest.slice(1).trim(), negOffset: null };
    if (rest.startsWith('-') && !rest.startsWith('--')) {
      return { container, kind, offset: null, negOffset: rest.slice(1).trim() };
    }
  }
  return null;
}

function rewriteStlAlgorithmCalls(line: string): string {
  const callRegex = /(\*?\s*\b(?:min_element|max_element)|(?<!\.)\b(?:sort|reverse|accumulate))\s*\(/g;
  let out = '';
  let cursor = 0;
  let m: RegExpExecArray | null;

  while ((m = callRegex.exec(line)) !== null) {
    const matchStart = m.index;
    if (matchStart < cursor) continue;
    const rawName = m[1].replace(/^\*\s*/, '').trim();
    const openIdx = line.indexOf('(', matchStart);
    const closeIdx = findMatchingDelim(line, openIdx);
    if (closeIdx === -1) continue;

    const args = splitTopLevelArgs(line.slice(openIdx + 1, closeIdx));
    if (args.length < 2) continue;

    const it1 = parseStlIterator(args[0]);
    const it2 = parseStlIterator(args[1]);
    if (!it1 || !it2 || it1.container !== it2.container) continue;

    const c = it1.container;
    const hasStart = Boolean(it1.offset);
    const hasEndBeginOffset = Boolean(it2.kind === 'begin' && it2.offset);
    const hasEndNegOffset = Boolean(it2.kind === 'end' && it2.negOffset);
    const isSubrange = hasStart || hasEndBeginOffset || hasEndNegOffset;

    const sliceStart = it1.offset || '0';
    const sliceEnd = hasEndBeginOffset
      ? it2.offset
      : hasEndNegOffset
        ? `${c}.length - (${it2.negOffset})`
        : null;
    const sliceExpr = !isSubrange
      ? c
      : sliceEnd
        ? `${c}.slice(${sliceStart}, ${sliceEnd})`
        : `${c}.slice(${sliceStart})`;

    let replacement: string | null = null;
    let consumeTrailingSemi = false;

    if (rawName === 'min_element' || rawName === 'max_element') {
      const fn = rawName === 'min_element' ? 'Math.min' : 'Math.max';
      replacement = `${fn}(...${sliceExpr})`;
    } else if (rawName === 'accumulate') {
      const init = args[2] ?? '0';
      replacement = `${sliceExpr}.reduce((__acc, __v) => __acc + __v, ${init})`;
    } else if (rawName === 'sort') {
      const descending =
        it1.kind === 'rbegin' || Boolean(args[2] && /\bgreater\b/.test(args[2]));
      const cmp = descending ? '(x, y) => y - x' : '(x, y) => x - y';
      if (!isSubrange) {
        replacement = `${c}.sort(${cmp})`;
      } else {
        const count = sliceEnd ? `(${sliceEnd}) - __ss` : `${c}.length - __ss`;
        replacement = `{ const __ss = ${sliceStart}; ${c}.splice(__ss, ${count}, ...${c}.slice(__ss${sliceEnd ? `, ${sliceEnd}` : ''}).sort(${cmp})); }`;
        consumeTrailingSemi = true;
      }
    } else if (rawName === 'reverse') {
      if (!isSubrange) {
        replacement = `${c}.reverse()`;
      } else {
        const count = sliceEnd ? `(${sliceEnd}) - __rs` : `${c}.length - __rs`;
        replacement = `{ const __rs = ${sliceStart}; ${c}.splice(__rs, ${count}, ...${c}.slice(__rs${sliceEnd ? `, ${sliceEnd}` : ''}).reverse()); }`;
        consumeTrailingSemi = true;
      }
    }

    if (!replacement) continue;

    let endCursor = closeIdx + 1;
    if (consumeTrailingSemi) {
      const after = line.slice(endCursor).match(/^\s*;/);
      if (after) endCursor += after[0].length;
    }

    out += line.slice(cursor, matchStart) + replacement;
    cursor = endCursor;
    callRegex.lastIndex = cursor;
  }

  return cursor === 0 ? line : out + line.slice(cursor);
}

function findMatchingAngleClose(str: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    if (str[i] === '<') depth++;
    else if (str[i] === '>') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function rewriteVectorDeclarations(
  line: string,
  vectors1D: Set<string>,
  vectors2D: Set<string>,
): string | null {
  const prefixMatch = line.match(/^(\s*)(?:(?:const|static|constexpr)\s+)*vector\s*</);
  if (!prefixMatch) return null;

  const indent = prefixMatch[1];
  const openAngle = line.indexOf('<');
  const closeAngle = findMatchingAngleClose(line, openAngle);
  if (closeAngle === -1) return null;

  const innerType = line.slice(openAngle + 1, closeAngle).trim();
  const is2D = /^vector\s*</.test(innerType);
  let rest = line.slice(closeAngle + 1).trim();
  // Strip optional reference/pointer on variable decl if any and trailing semicolon
  if (rest.endsWith(';')) rest = rest.slice(0, -1).trim();
  if (!rest) return null;

  const declarators = splitTopLevelArgs(rest).filter(Boolean);
  if (declarators.length === 0) return null;

  const jsDecls: string[] = [];
  for (const decl of declarators) {
    // Case 1: name = { ... }
    const braceInit = decl.match(/^([a-zA-Z_]\w*)\s*=\s*\{([\s\S]*)\}$/);
    if (braceInit) {
      const [, name, vals] = braceInit;
      (is2D ? vectors2D : vectors1D).add(name);
      jsDecls.push(`${name} = [${vals}]`);
      continue;
    }

    // Case 2: name = expr
    const eqInit = decl.match(/^([a-zA-Z_]\w*)\s*=\s*([\s\S]+)$/);
    if (eqInit) {
      const [, name, expr] = eqInit;
      const trimmedExpr = expr.trim();
      (is2D ? vectors2D : vectors1D).add(name);
      if (vectors2D.has(trimmedExpr)) {
        jsDecls.push(`${name} = ${trimmedExpr}.map((__r) => [...__r])`);
      } else if (vectors1D.has(trimmedExpr)) {
        jsDecls.push(`${name} = [...${trimmedExpr}]`);
      } else {
        jsDecls.push(`${name} = ${trimmedExpr}`);
      }
      continue;
    }

    // Case 3: name(args...) constructor
    const ctorMatch = decl.match(/^([a-zA-Z_]\w*)\s*\(([\s\S]*)\)$/);
    if (ctorMatch) {
      const [, name, rawCtorArgs] = ctorMatch;
      const ctorArgs = splitTopLevelArgs(rawCtorArgs);
      (is2D ? vectors2D : vectors1D).add(name);
      if (ctorArgs.length === 1) {
        jsDecls.push(
          is2D
            ? `${name} = Array.from({length: ${ctorArgs[0]}}, () => [])`
            : `${name} = new Array(${ctorArgs[0]}).fill(0)`,
        );
      } else if (ctorArgs.length >= 2) {
        const sizeArg = ctorArgs[0];
        const fillArg = ctorArgs[1];
        const innerVec = fillArg.match(/^vector\s*<[^>]+>\s*\(([\s\S]*)\)$/);
        if (is2D && innerVec) {
          const innerArgs = splitTopLevelArgs(innerVec[1]);
          const cols = innerArgs[0] || '0';
          const val = innerArgs[1] ?? '0';
          jsDecls.push(`${name} = Array.from({length: ${sizeArg}}, () => new Array(${cols}).fill(${val}))`);
        } else if (is2D) {
          jsDecls.push(`${name} = Array.from({length: ${sizeArg}}, () => [...(${fillArg})])`);
        } else {
          jsDecls.push(`${name} = new Array(${sizeArg}).fill(${fillArg})`);
        }
      } else {
        jsDecls.push(`${name} = []`);
      }
      continue;
    }

    // Case 4: bare identifier `name`
    const bareMatch = decl.match(/^([a-zA-Z_]\w*)$/);
    if (bareMatch) {
      const name = bareMatch[1];
      (is2D ? vectors2D : vectors1D).add(name);
      jsDecls.push(`${name} = []`);
      continue;
    }

    // Unrecognized declarator syntax — bail out so regex fallbacks can handle
    return null;
  }

  return `${indent}let ${jsDecls.join(', ')};`;
}

function transpileSingleStatement(
  statement: string,
  inClass: boolean,
  vectors1D: Set<string>,
  vectors2D: Set<string>,
): { js: string; isClassSolution?: boolean; inClass?: boolean; methodName?: string } {
  let line = statement;

  if (!line.trim()) return { js: '' };
  if (line.trim().startsWith('//')) return { js: line };
  if (line.trim().startsWith('/*') && line.trim().endsWith('*/')) return { js: line };
  if (/^\s*(?:\/\*.*?\*\/\s*)*#/.test(line)) return { js: `// ${line.trim()}` };
  if (/^\s*using\s+namespace\s+std\s*;/.test(line)) return { js: `// ${line.trim()}` };
  if (
    /^\s*(?:fastio\s*;?|(?:ios_base\s*::\s*sync_with_stdio|cin\s*\.\s*tie|cout\s*\.\s*tie)\s*\([^)]*\)\s*;?)/.test(
      line,
    )
  ) {
    return { js: `// ${line.trim()}` };
  }
  if (/^\s*class\s+Solution\b/.test(line)) {
    return {
      js: line.replace(/class\s+Solution[^{]*/, 'class Solution '),
      isClassSolution: true,
      inClass: true,
    };
  }
  if (/^\s*(public|private|protected)\s*:/.test(line)) {
    return { js: `// ${line.trim()}` };
  }
  if (inClass && /^\s*\}\s*;\s*$/.test(line)) {
    return { js: '}', inClass: false };
  }

  // Function / Method detection
  const fnMatch = line.match(
    /^\s*(?:(?:public|private|protected|static|inline|virtual|constexpr)\s+)*(?:void|int|long(?:\s+long)?|double|float|bool|char|string|auto|ListNode\*?|TreeNode\*?|(?:std::)?(?:vector|unordered_map|map|unordered_set|set|pair|list|deque|stack|queue)\s*<(?:[^<>]|<[^>]*>)+>[*&]*)(?:\s+|(?<=[*>]))([a-zA-Z_]\w*)\s*\(([^)]*)\)\s*(?:const\s*)?(\{?)\s*$/,
  );
  if (fnMatch) {
    const name = fnMatch[1];
    const rawParams = fnMatch[2];
    const hasBrace = fnMatch[3] === '{';
    const cleanParams = rawParams
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => {
        const m = p.match(/([a-zA-Z_]\w*)\s*$/);
        return m ? m[1] : p;
      })
      .join(', ');
    const indent = line.match(/^\s*/)?.[0] || '';
    const js = inClass
      ? `${indent}${name}(${cleanParams}) ${hasBrace ? '{' : ''}`
      : `${indent}function ${name}(${cleanParams}) ${hasBrace ? '{' : ''}`;
    return { js, methodName: inClass && name !== 'Solution' ? name : undefined };
  }

  line = line.replace(/std::/g, '');
  line = line.replace(/\bfastio\s*;?/g, '/* fastio */');

  // Inline cin/cout so `int n; cin >> n;` and `for (...) cin >> a[i];` still
  // go through the later type / for-loop rewrites instead of returning early.
  if (/\bcin\s*>>/.test(line)) {
    line = line.replace(/\bcin\s*((?:>>\s*[^;]+)+)/g, (_m, rest: string) => {
      const vars = String(rest)
        .split(/>>/)
        .map((v) => v.trim())
        .filter(Boolean);
      return vars.map((v) => `${v} = __cin_next()`).join('; ');
    });
  }

  if (/\bcout\s*<</.test(line)) {
    line = line.replace(/\bcout\s*((?:<<[^;]+)+)/g, (_m, chain: string) => {
      const rawContent = String(chain).replace(/^<</, '').replace(/;\s*$/, '');
      const rawTokens = splitCoutTokens(rawContent)
        .map((p) => p.trim())
        .filter((p) => p && p !== 'endl');
      const processedTokens = rawTokens.map((tok) =>
        tok
          .replace(/\b(?<!\.)min\s*\(\s*\{([^}]+)\}\s*\)/g, 'Math.min($1)')
          .replace(/\b(?<!\.)max\s*\(\s*\{([^}]+)\}\s*\)/g, 'Math.max($1)'),
      );
      return `console.log(${processedTokens.join(', ')})`;
    });
  }

  line = line.replace(/->/g, '.');
  line = line.replace(/\bswap\s*\(\s*([^,]+?)\s*,\s*([^)]+?)\s*\)/g, '([$1, $2] = [$2, $1])');
  line = line.replace(/\breturn\s*\{([^}]*)\}\s*;/g, 'return [$1];');

  // Strip C++ static_cast / const_cast / reinterpret_cast and C-style primitive casts (e.g. (int)A.size())
  line = line.replace(/\b(?:static_cast|const_cast|reinterpret_cast)\s*<[^>]+>\s*/g, '');
  line = line.replace(
    /(?<![a-zA-Z0-9_])\((?:const\s+)?(?:unsigned\s+|signed\s+)?(?:long\s+long(?:\s+int)?|long|int|short|double|float|char|bool|size_t)\s*\)\s*(?=[a-zA-Z0-9_([\-+!~])/g,
    '',
  );

  // Convert container helpers & limits before vector constructors / STL iterator rewriting
  line = line.replace(/\.\s*size\s*\(\s*\)/g, '.length');
  line = line.replace(/\.\s*push_back\s*\(/g, '.push(');
  line = line.replace(/\.\s*pop_back\s*\(\s*\)/g, '.pop()');
  line = line.replace(/\.\s*empty\s*\(\s*\)/g, '.length === 0');
  line = line.replace(/\b(?:INT_MAX|LLONG_MAX)\b/g, 'Infinity');
  line = line.replace(/\b(?:INT_MIN|LLONG_MIN)\b/g, '-Infinity');

  // Handle single and multi-declarator vector lines (e.g. vector<int> front(n, 0), cur(n, 0);)
  const rewrittenVec = rewriteVectorDeclarations(line, vectors1D, vectors2D);
  if (rewrittenVec !== null) {
    return { js: rewrittenVec };
  }

  // Vector fallback patterns (in case vector decl follows another statement on the same line)
  line = line.replace(
    /\b(?:(?:const|static)\s+)*vector\s*<\s*vector\s*<[^>]+>\s*>\s*([a-zA-Z_]\w*)\s*\(([^,]+),\s*vector\s*<[^>]+>\s*\(([^,)]+)(?:,\s*([^)]+))?\)\s*\)\s*;/g,
    'let $1 = Array.from({length: $2}, () => new Array($3).fill($4 !== undefined ? $4 : 0));',
  );
  line = line.replace(
    /\b(?:(?:const|static)\s+)*vector\s*<[^>]+>\s*([a-zA-Z_]\w*)\s*=\s*\{([^}]*)\}\s*;/g,
    'let $1 = [$2];',
  );
  line = line.replace(
    /\b(?:(?:const|static)\s+)*vector\s*<[^>]+>\s*([a-zA-Z_]\w*)\s*\(([^,]+),\s*(.+)\)\s*;/g,
    'let $1 = new Array($2).fill($3);',
  );
  line = line.replace(
    /\b(?:(?:const|static)\s+)*vector\s*<[^>]+>\s*([a-zA-Z_]\w*)\s*\(([^,)]+)\)\s*;/g,
    'let $1 = new Array($2).fill(0);',
  );
  line = line.replace(/\b(?:(?:const|static)\s+)*vector\s*<[^>]+>\s*([a-zA-Z_]\w*)\s*;/g, 'let $1 = [];');

  // C++ STL sort, reverse, *min_element, *max_element, accumulate (method & free-function iterators)
  line = rewriteStlAlgorithmCalls(line);

  // Pair support
  line = line.replace(/\bpair\s*<[^>]+>\s*([a-zA-Z_]\w*)\s*=\s*\{([^}]*)\}\s*;/g, 'let $1 = [$2];');
  line = line.replace(/\bpair\s*<[^>]+>\s*([a-zA-Z_]\w*)\s*;/g, 'let $1 = [0, 0];');
  line = line.replace(/\bmake_pair\s*\(\s*([^,]+)\s*,\s*([^)]+)\s*\)/g, '[$1, $2]');
  line = line.replace(/\.first\b/g, '[0]');
  line = line.replace(/\.second\b/g, '[1]');

  line = line.replace(/\b(?:unordered_map|map)\s*<[^>]+>\s*([a-zA-Z_]\w*)\s*;/g, 'let $1 = {};');
  line = line.replace(/\b(?:unordered_set|set)\s*<[^>]+>\s*([a-zA-Z_]\w*)\s*;/g, 'let $1 = new Set();');
  line = line.replace(/\b([a-zA-Z_]\w*)\s*\.\s*find\s*\(([^)]+)\)\s*!=\s*\1\s*\.\s*end\s*\(\s*\)/g, '($2 in $1)');
  line = line.replace(/\b([a-zA-Z_]\w*)\s*\.\s*find\s*\(([^)]+)\)\s*==\s*\1\s*\.\s*end\s*\(\s*\)/g, '(!($2 in $1))');
  line = line.replace(/\b([a-zA-Z_]\w*)\s*\.\s*count\s*\(([^)]+)\)/g, '($2 in $1 ? 1 : 0)');

  // Fixed size arrays: int a[100]; int a[n];
  line = line.replace(
    /\b(?:(?:const|constexpr|static|unsigned|signed)\s+)*(?:int|long(?:\s+long)?|double|float|char|bool)\s+([a-zA-Z_]\w*)\s*\[([^\]]+)\]\s*;/g,
    'let $1 = new Array($2).fill(0);',
  );

  line = line.replace(
    /\b(?:(?:const|constexpr|static|unsigned|signed)\s+)*(?:int|long(?:\s+long)?|double|float|char|string|bool)\s+([a-zA-Z_]\w*)\s*\[\]\s*=\s*\{([^}]*)\}\s*;/g,
    'let $1 = [$2];',
  );
  line = line.replace(
    /\b(?:(?:const|constexpr|static|unsigned|signed)\s+)*(?:int|long(?:\s+long)?|double|float|char|string|bool|auto|size_t|ListNode\*?|TreeNode\*?|[A-Za-z_]\w*\*)\s+([a-zA-Z_]\w*(?:\s*=[^,;]+)?(?:\s*,\s*[a-zA-Z_]\w*(?:\s*=[^,;]+)?)*)\s*;/g,
    'let $1;',
  );
  line = line.replace(/\bfor\s*\(\s*(?:(?:const|unsigned|signed)\s+)*(?:int|long(?:\s+long)?|size_t|auto)\s+/g, 'for (let ');
  line = line.replace(
    /\bfor\s*\(\s*(?:const\s+)?(?:auto|int|long(?:\s+long)?|char|string|ListNode\*?|TreeNode\*?|[A-Za-z_]\w*\*?)\s*(?:[&*]\s*)?([a-zA-Z_]\w*)\s*:\s*([^)]+)\)/g,
    'for (let $1 of $2)',
  );
  line = line.replace(/=\s*\{([^}]+)\}\s*;/g, '= [$1];');
  line = line.replace(/\b(?<!\.)min\s*\(\s*\{([^}]+)\}\s*\)/g, 'Math.min($1)');
  line = line.replace(/\b(?<!\.)max\s*\(\s*\{([^}]+)\}\s*\)/g, 'Math.max($1)');
  line = line.replace(/\b(?<!\.)max\s*\(/g, 'Math.max(');
  line = line.replace(/\b(?<!\.)min\s*\(/g, 'Math.min(');
  line = line.replace(/\b(?<!\.)abs\s*\(/g, 'Math.abs(');
  line = line.replace(/\b(nullptr|NULL)\b/g, 'null');

  // Value-copy semantics for C++ vector assignments (e.g. `front = cur;` -> `front = [...cur];`)
  const vecAssignMatch = line.match(/^(\s*)([a-zA-Z_]\w*)\s*=\s*([a-zA-Z_]\w*)\s*;$/);
  if (vecAssignMatch) {
    const [, indent, lhs, rhs] = vecAssignMatch;
    if (vectors2D.has(lhs) && vectors2D.has(rhs)) {
      return { js: `${indent}${lhs} = ${rhs}.map((__r) => [...__r]);` };
    }
    if (vectors1D.has(lhs) && vectors1D.has(rhs)) {
      return { js: `${indent}${lhs} = [...${rhs}];` };
    }
  }

  return { js: line };
}

export function transpileCppToJs(cppCode: string): TranspileResult {
  const lines = cppCode.split('\n');
  const jsLines: string[] = new Array(lines.length).fill('');

  let isClassSolution = false;
  let inClass = false;
  let methodName: string | undefined;
  const vectors1D = new Set<string>();
  const vectors2D = new Set<string>();

  let currStart = 0;
  let acc = '';

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    if (acc === '') {
      currStart = i;
      acc = rawLine;
    } else {
      const prevTrimmed = acc.trim();
      const joiner =
        prevTrimmed.endsWith('.') || prevTrimmed.endsWith('->') || prevTrimmed.endsWith('(')
          ? ''
          : ' ';
      acc += joiner + rawLine.trim();
    }

    if (!isLineIncomplete(acc) || i === lines.length - 1) {
      const res = transpileSingleStatement(acc, inClass, vectors1D, vectors2D);
      if (res.isClassSolution) isClassSolution = true;
      if (res.inClass !== undefined) inClass = res.inClass;
      if (res.methodName) {
        if (!methodName) methodName = res.methodName;
        vectors1D.clear();
        vectors2D.clear();
      } else if (/^\s*function\s+/.test(res.js)) {
        vectors1D.clear();
        vectors2D.clear();
      }

      if (currStart === i) {
        jsLines[i] = res.js;
      } else {
        // Multiline statement: comment out previous lines to preserve 1:1 line numbers
        for (let k = currStart; k < i; k++) {
          const indent = lines[k].match(/^\s*/)?.[0] || '';
          jsLines[k] = `${indent}// ${lines[k].trim()}`;
        }
        jsLines[i] = res.js;
      }
      acc = '';
    }
  }

  return {
    code: jsLines.join('\n'),
    isClassSolution,
    methodName,
  };
}

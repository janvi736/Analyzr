/* ════════════════════════════════════════════
   C STATIC ANALYZER  —  analyzer.js

   Pipeline:
     1. lexer(code)           → token[]
     2. buildSymbolTable()    → table{}
     3. check(tokens, table)  → issue[]
     4. report(issues)        → DOM cards
════════════════════════════════════════════ */


/* ════════════════════════════════════════════
   STEP 1 — LEXER
   Breaks raw C text into a flat token array.
   Each token: { val, type, line }
════════════════════════════════════════════ */

const C_TYPES  = ['int','char','float','double','long','short','unsigned','signed'];
const KEYWORDS = [...C_TYPES,
  'void','if','else','for','while','do','return',
  'break','continue','switch','case','default',
  'struct','typedef','sizeof','NULL','include'
];

function lexer(code) {
  const tokens = [];
  let i = 0, line = 1;

  while (i < code.length) {

    if (code[i] === '\n') { line++; i++; continue; }
    if (code[i] === ' ' || code[i] === '\t') { i++; continue; }

    /* single-line comment */
    if (code[i] === '/' && code[i+1] === '/') {
      let val = '';
      while (i < code.length && code[i] !== '\n') val += code[i++];
      tokens.push({ val, type: 'COMMENT', line }); continue;
    }

    /* block comment */
    if (code[i] === '/' && code[i+1] === '*') {
      let val = ''; i += 2;
      while (i < code.length && !(code[i] === '*' && code[i+1] === '/')) {
        if (code[i] === '\n') line++;
        val += code[i++];
      }
      i += 2;
      tokens.push({ val, type: 'COMMENT', line }); continue;
    }

    /* preprocessor */
    if (code[i] === '#') {
      let val = '';
      while (i < code.length && code[i] !== '\n') val += code[i++];
      tokens.push({ val, type: 'PREPROC', line }); continue;
    }

    /* string literal */
    if (code[i] === '"') {
      let val = '"'; i++;
      while (i < code.length && code[i] !== '"') {
        if (code[i] === '\\') val += code[i++];
        val += code[i++];
      }
      val += '"'; i++;
      tokens.push({ val, type: 'STRING', line }); continue;
    }

    /* char literal */
    if (code[i] === "'") {
      let val = "'"; i++;
      while (i < code.length && code[i] !== "'") val += code[i++];
      val += "'"; i++;
      tokens.push({ val, type: 'CHAR', line }); continue;
    }

    /* number */
    if (code[i] >= '0' && code[i] <= '9') {
      let val = '';
      while (i < code.length && /[0-9a-fA-FxX.]/.test(code[i])) val += code[i++];
      tokens.push({ val, type: 'NUMBER', line }); continue;
    }

    /* identifier or keyword */
    if (/[a-zA-Z_]/.test(code[i])) {
      let val = '';
      while (i < code.length && /[a-zA-Z0-9_]/.test(code[i])) val += code[i++];
      const type = KEYWORDS.includes(val) ? 'KEYWORD' : 'IDENTIFIER';
      tokens.push({ val, type, line }); continue;
    }

    /* two-char operators */
    const two = code[i] + code[i+1];
    if (['==','!=','<=','>=','&&','||','->','++','--','+=','-=','*=','/='].includes(two)) {
      tokens.push({ val: two, type: 'OPERATOR', line }); i += 2; continue;
    }

    /* single-char operator */
    if ('=<>!&|+-*/%'.includes(code[i])) {
      tokens.push({ val: code[i], type: 'OPERATOR', line }); i++; continue;
    }

    /* punctuation */
    tokens.push({ val: code[i], type: 'SYMBOL', line });
    i++;
  }

  return tokens;
}


/* ════════════════════════════════════════════
   STEP 2a — SYMBOL TABLE

   First pass that records every variable:
   table[varName] = {
     type        : 'int' | 'float' | 'char' | ...
     line        : declaration line number
     initialized : true | false
     isArray     : true | false
     arraySize   : number  (only when isArray)
     initToken   : token   (value after =, if any)
     assignedAt  : Set of line numbers where name = appears
   }
════════════════════════════════════════════ */

function buildSymbolTable(tokens) {
  const table = {};

  tokens.forEach((tok, i) => {
    const t1 = tokens[i+1];
    const t2 = tokens[i+2];
    const t3 = tokens[i+3];
    const t4 = tokens[i+4];

    if (tok.type !== 'KEYWORD' || !C_TYPES.includes(tok.val)) return;

    /* pointer:  int* p  or  int *p */
    if (t1?.val === '*' && t2?.type === 'IDENTIFIER') {
      const name = t2.val;
      if (!table[name]) {
        table[name] = {
          type: tok.val + '*', line: t2.line,
          initialized: t3?.val === '=',
          isArray: false, arraySize: 0,
          initToken: t4 || null,
          assignedAt: new Set()
        };
      }
      return;
    }

    if (!t1 || t1.type !== 'IDENTIFIER') return;
    const name = t1.val;

    /* array:  int arr[5] */
    if (t2?.val === '[' && t3?.type === 'NUMBER' && t4?.val === ']') {
      table[name] = {
        type: tok.val, line: t1.line,
        initialized: true,
        isArray: true,
        arraySize: parseInt(t3.val, 10),
        initToken: null,
        assignedAt: new Set()
      };
      return;
    }

    /* declared with value:  int x = 5 */
    if (t2?.val === '=') {
      table[name] = {
        type: tok.val, line: t1.line,
        initialized: true,
        isArray: false, arraySize: 0,
        initToken: t3 || null,
        assignedAt: new Set([t1.line])
      };
      return;
    }

    /* declared without value:  int x; */
    if (t2?.val === ';' || t2?.val === ',' || t2?.val === ')') {
      if (!table[name]) {
        table[name] = {
          type: tok.val, line: t1.line,
          initialized: false,
          isArray: false, arraySize: 0,
          initToken: null,
          assignedAt: new Set()
        };
      }
    }
  });

  /* second micro-pass: record every  name = ...  assignment */
  tokens.forEach((tok, i) => {
    const prev = tokens[i-1];
    if (tok.val === '=' && prev?.type === 'IDENTIFIER'
        && tokens[i+1]?.val !== '=') {
      if (table[prev.val]) {
        table[prev.val].assignedAt.add(tok.line);
        table[prev.val].initialized = true;
      }
    }
  });

  return table;
}


/* ════════════════════════════════════════════
   STEP 2b — PATTERN CHECKER
   Loops token array, runs all checks.
   Returns: [{ line, severity, code, msg, hint }]
════════════════════════════════════════════ */

function check(tokens, table) {
  const issues  = [];
  const flagged = new Set();

  function error(line, code, msg, hint) {
    issues.push({ line, severity: 'error', code, msg, hint });
  }
  function warn(line, code, msg, hint) {
    issues.push({ line, severity: 'warning', code, msg, hint });
  }
  function once(key, fn) {
    if (!flagged.has(key)) { flagged.add(key); fn(); }
  }

  tokens.forEach((tok, i) => {
    const next  = tokens[i+1];
    const next2 = tokens[i+2];
    const next3 = tokens[i+3];
    const next4 = tokens[i+4];

    /* ── E01  gets() ──────────────────────── */
    if (tok.val === 'gets')
      error(tok.line, 'E01',
        'gets() has no bounds check — always causes buffer overflow',
        'Use fgets(buf, sizeof(buf), stdin) instead');

    /* ── E02  division by zero ────────────── */
    if (tok.val === '/' && next?.val === '0')
      error(tok.line, 'E02',
        'Division by literal zero — undefined behaviour',
        'Check divisor before dividing: if (b != 0)');

    /* ── W01  strcpy / strcat ─────────────── */
    if (tok.val === 'strcpy')
      warn(tok.line, 'W01',
        'strcpy() does not check destination size — risk of overflow',
        'Use strncpy(dest, src, sizeof(dest) - 1) instead');

    if (tok.val === 'strcat')
      warn(tok.line, 'W01',
        'strcat() does not check destination size — risk of overflow',
        'Use strncat(dest, src, sizeof(dest) - strlen(dest) - 1)');

    /* ── W02  scanf no width ──────────────── */
    if (tok.val === 'scanf' && next?.type === 'STRING'
        && next.val.includes('%s') && !/%\d+s/.test(next.val))
      warn(tok.line, 'W02',
        'scanf("%s") has no width limit — input can overflow buffer',
        'Use scanf("%63s", buf) to cap input to buffer size minus 1');

    /* ── W03  assignment in if ────────────── */
    if (tok.val === 'if' && next?.val === '('
        && next2?.type === 'IDENTIFIER' && next3?.val === '=')
      warn(tok.line, 'W03',
        'Possible assignment (=) inside if-condition — did you mean ==?',
        'Use == for comparison; wrap in extra parens if intentional');

    /* ── W04  malloc no NULL check ────────── */
    if (tok.val === 'malloc') {
      const nearby = tokens.slice(i, i+15).map(t => t.val);
      if (!nearby.includes('NULL') && !nearby.includes('!'))
        warn(tok.line, 'W04',
          'malloc() result not checked for NULL — allocation can fail silently',
          'Add: if (ptr == NULL) { perror("malloc"); exit(1); }');
    }

    /* ── W05  printf no newline ───────────── */
    if (tok.val === 'printf' && next?.type === 'STRING'
        && !next.val.includes('\\n'))
      warn(tok.line, 'W05',
        'printf() string has no newline — output may not flush to screen',
        'Add \\n at the end of your format string');

    /* ── E04  UNINITIALIZED VARIABLE ─────────
       Identifier used in load context but never
       assigned before this line in the table.
    ─────────────────────────────────────────── */
    if (tok.type === 'IDENTIFIER' && table[tok.val]) {
      const entry = table[tok.val];

      const isDeclarationLine  = tok.line === entry.line;
      const isLeftOfAssignment = next?.val === '=' && next2?.val !== '=';
      const isFunctionCall     = next?.val === '(';
      const isArrayAccess      = next?.val === '[';

      if (!isDeclarationLine && !isLeftOfAssignment
          && !isFunctionCall && !isArrayAccess) {

        const assignedBeforeHere =
          [...entry.assignedAt].some(l => l < tok.line);

        if (!entry.initialized && !assignedBeforeHere) {
          once(`uninit-${tok.val}-${tok.line}`, () => {
            error(tok.line, 'E04',
              `Uninitialized variable: '${tok.val}' is used before being assigned a value`,
              `Initialize when declaring: ${entry.type} ${tok.val} = 0;`);
          });
        }
      }
    }

    /* ── E05 / W06  TYPE MISMATCH ────────────
       Pattern: TYPE IDENTIFIER = VALUE
       Compare declared type vs value token type.
    ─────────────────────────────────────────── */

    /* int x = 3.14  →  float value into int */
    if (tok.type === 'KEYWORD' && C_TYPES.includes(tok.val)
        && next?.type  === 'IDENTIFIER'
        && next2?.val  === '='
        && next3?.type === 'NUMBER'
        && next3.val.includes('.')) {
      if (['int','char','short','long','unsigned','signed'].includes(tok.val)) {
        once(`tm-float-${next.val}-${tok.line}`, () => {
          warn(tok.line, 'W06',
            `Type mismatch: float value '${next3.val}' assigned to '${tok.val} ${next.val}' — decimal part will be lost`,
            `Declare as float or double, or cast: (${tok.val})${next3.val}`);
        });
      }
    }

    /* int x = "hello"  →  string into non-pointer */
    if (tok.type === 'KEYWORD' && C_TYPES.includes(tok.val)
        && next?.type  === 'IDENTIFIER'
        && next2?.val  === '='
        && next3?.type === 'STRING') {
      once(`tm-str-${next.val}-${tok.line}`, () => {
        error(tok.line, 'E05',
          `Type mismatch: string literal assigned to '${tok.val} ${next.val}' — strings need char* or char[]`,
          `Change to: char* ${next.val} = ${next3.val};`);
      });
    }

    /* int* p = 42  →  plain number into pointer */
    if (tok.type === 'KEYWORD' && C_TYPES.includes(tok.val)
        && next?.val   === '*'
        && next2?.type === 'IDENTIFIER'
        && next3?.val  === '='
        && next4?.type === 'NUMBER') {
      once(`tm-ptr-${next2.val}-${tok.line}`, () => {
        warn(tok.line, 'W06',
          `Type mismatch: integer '${next4.val}' assigned to pointer '${tok.val}* ${next2.val}'`,
          `Pointers store memory addresses, not plain numbers. Did you mean NULL?`);
      });
    }

    /* ── E06  ARRAY OUT OF BOUNDS ────────────
       Pattern: IDENTIFIER [ NUMBER ]
       Look up array size in symbol table.
       Flag if index >= size or index < 0.
    ─────────────────────────────────────────── */
    if (tok.type === 'IDENTIFIER'
        && next?.val   === '['
        && next2?.type === 'NUMBER'
        && next3?.val  === ']') {

      const arrName = tok.val;
      const index   = parseInt(next2.val, 10);
      const entry   = table[arrName];

      /* negative index */
      if (index < 0) {
        once(`neg-idx-${arrName}-${tok.line}`, () => {
          error(tok.line, 'E06',
            `Negative array index: '${arrName}[${index}]' — indices must be 0 or greater`,
            `Array indices in C start at 0`);
        });
      }

      /* index past declared size */
      if (entry && entry.isArray && index >= entry.arraySize) {
        once(`oob-${arrName}-${index}-${tok.line}`, () => {
          error(tok.line, 'E06',
            `Array out of bounds: '${arrName}[${index}]' — array size is ${entry.arraySize}, valid range is 0 to ${entry.arraySize - 1}`,
            `Use index 0–${entry.arraySize - 1}, or declare larger: ${entry.type} ${arrName}[${index + 1}]`);
        });
      }
    }

  });

  issues.sort((a, b) => a.line - b.line);
  return issues;
}


/* ════════════════════════════════════════════
   STEP 3 — REPORTER
   Builds HTML cards and injects into the DOM.
════════════════════════════════════════════ */

function report(issues, srcLines) {
  const summaryEl = document.getElementById('summary');
  const resultsEl = document.getElementById('results');

  const errCount  = issues.filter(x => x.severity === 'error').length;
  const warnCount = issues.filter(x => x.severity === 'warning').length;

  if (issues.length === 0) {
    summaryEl.innerHTML = '<span class="pill pill-ok">No issues found</span>';
    resultsEl.innerHTML = '';
    return;
  }

  summaryEl.innerHTML =
    (errCount  ? `<span class="pill pill-error">${errCount} error${errCount > 1 ? 's' : ''}</span>` : '') +
    (warnCount ? `<span class="pill pill-warning">${warnCount} warning${warnCount > 1 ? 's' : ''}</span>` : '');

  resultsEl.innerHTML = issues.map(issue => {
    const srcLine = (srcLines[issue.line - 1] || '').trim();
    return `
      <div class="card ${issue.severity}">
        <div class="card-top">
          <span class="badge ${issue.severity}">
            ${issue.severity.toUpperCase()} ${issue.code}
          </span>
          <span class="line-num">Line ${issue.line}</span>
        </div>
        <div class="msg">${issue.msg}</div>
        ${srcLine ? `<div class="src-line">${issue.line} │ ${srcLine}</div>` : ''}
        <div class="hint">${issue.hint}</div>
      </div>
    `;
  }).join('');
}


/* ════════════════════════════════════════════
   MAIN — wires everything, attaches button
   No onclick in HTML — all done here.
════════════════════════════════════════════ */

function run() {
  const src      = document.getElementById('code').value;
  const srcLines = src.split('\n');

  const tokens = lexer(src);               /* Step 1  — tokenize     */
  const table  = buildSymbolTable(tokens); /* Step 2a — symbol table */
  const issues = check(tokens, table);     /* Step 2b — all checks   */
  report(issues, srcLines);               /* Step 3  — render cards */
}

/* Attach button listener here — zero JS in HTML */
document.addEventListener('DOMContentLoaded', function () {
  document.getElementById('analyze-btn').addEventListener('click', run);
});

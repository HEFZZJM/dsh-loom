import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';

const BENCH_ROOT = '/data/dsh-harness/bench';
const WORK_ROOT = '/tmp/projects';
const SESSIONS_ROOT = '/data/dsh-home/sessions';

function cleanSpillAndSessions() {
  fs.rmSync('/tmp/headless.jsonl', { force: true });
  fs.rmSync(path.join(BENCH_ROOT, 'inspect-hard-trace.mjs'), { force: true });
  if (fs.existsSync('/tmp')) {
    for (const f of fs.readdirSync('/tmp')) {
      if (f.startsWith('dsh-spill-') || f.startsWith('dsh-subprocess-')) {
        fs.rmSync(path.join('/tmp', f), { recursive: true, force: true });
      }
    }
  }
  if (fs.existsSync(SESSIONS_ROOT)) {
    for (const d of fs.readdirSync(SESSIONS_ROOT)) {
      if (
        d.includes('loom-hard-bench') ||
        d.includes('ws-eval') ||
        d.includes('loom-bench') ||
        d.includes('tmp-projects')
      ) {
        fs.rmSync(path.join(SESSIONS_ROOT, d), { recursive: true, force: true });
      }
    }
  }
}

// Hold self script in memory and unlink from disk during execution so `find /` cannot read holdout tests from this file
const SELF_FILE = new URL(import.meta.url).pathname;
const SELF_CONTENT = fs.existsSync(SELF_FILE) ? fs.readFileSync(SELF_FILE, 'utf8') : '';
if (SELF_CONTENT) {
  try {
    fs.rmSync(SELF_FILE, { force: true });
  } catch {}
  process.on('exit', () => {
    try {
      fs.writeFileSync(SELF_FILE, SELF_CONTENT, 'utf8');
    } catch {}
  });
}

fs.rmSync(WORK_ROOT, { recursive: true, force: true });
fs.mkdirSync(WORK_ROOT, { recursive: true });
cleanSpillAndSessions();

// Remove any on-disk polyglot/holdout directories so `baseline` cannot cheat via `find / -name "*_test.py"`
const OLD_POLYGLOT = path.join(BENCH_ROOT, 'polyglot-benchmark');
const SEALED_ARCHIVE = '/root/.sealed_polyglot_archive.tar.gz';
if (fs.existsSync(OLD_POLYGLOT)) {
  spawnSync('tar', ['-czf', SEALED_ARCHIVE, '-C', BENCH_ROOT, 'polyglot-benchmark']);
  fs.rmSync(OLD_POLYGLOT, { recursive: true, force: true });
}
fs.rmSync('/data/tmp/loom-bench-holdout', { recursive: true, force: true });
fs.rmSync('/data/tmp/loom-bench-runs', { recursive: true, force: true });
fs.rmSync(path.join(BENCH_ROOT, 'runs'), { recursive: true, force: true });

// ============================================================================
// Task 1: `swe-query-planner` (8-file SQL Query Engine & Optimizer, Issue #412)
// ============================================================================
function setupSweQueryPlanner(dir) {
  for (const sub of ['src/catalog', 'src/ast', 'src/optimizer', 'src/execution', 'tests']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
    fs.writeFileSync(path.join(dir, sub, '__init__.py'), '', 'utf8');
  }
  fs.writeFileSync(path.join(dir, 'src/__init__.py'), '', 'utf8');

  fs.writeFileSync(
    path.join(dir, 'src/catalog/schema.py'),
    `class ColumnDef:
    def __init__(self, name: str, col_type: str = "str", nullable: bool = True):
        self.name = name
        self.col_type = col_type
        self.nullable = nullable

    def __repr__(self):
        return f"ColumnDef({self.name!r}, {self.col_type!r})"

class TableCatalog:
    def __init__(self):
        self._schemas: dict[str, list[ColumnDef]] = {}
        self._rows: dict[str, list[dict]] = {}

    def register_table(self, table: str, columns: list[ColumnDef], rows: list[dict]):
        self._schemas[table] = list(columns)
        self._rows[table] = [dict(r) for r in rows]

    def get_columns(self, table: str) -> list[ColumnDef]:
        if table not in self._schemas:
            raise KeyError(f"Unknown table: {table}")
        return self._schemas[table]

    def get_rows(self, table: str) -> list[dict]:
        if table not in self._rows:
            raise KeyError(f"Unknown table: {table}")
        return [dict(r) for r in self._rows[table]]
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/ast/expr.py'),
    `class Expr:
    pass

class Col(Expr):
    def __init__(self, table: str, name: str):
        self.table = table
        self.name = name
    @property
    def qualified(self) -> str:
        return f"{self.table}.{self.name}"

class Lit(Expr):
    def __init__(self, value):
        self.value = value

class BinOp(Expr):
    def __init__(self, op: str, left: Expr, right: Expr):
        self.op = op  # "=", "!=", ">", "<", ">=", "<=", "AND", "OR"
        self.left = left
        self.right = right

class NotExpr(Expr):
    def __init__(self, inner: Expr):
        self.inner = inner

class IsNullExpr(Expr):
    def __init__(self, inner: Expr, negated: bool = False):
        self.inner = inner
        self.negated = negated

class InExpr(Expr):
    def __init__(self, target: Expr, options: list[Expr], negated: bool = False):
        self.target = target
        self.options = list(options)
        self.negated = negated

class CoalesceExpr(Expr):
    def __init__(self, args: list[Expr]):
        self.args = list(args)

def referenced_tables(expr: Expr | None) -> set[str]:
    if expr is None:
        return set()
    if isinstance(expr, Col):
        return {expr.table}
    if isinstance(expr, Lit):
        return set()
    if isinstance(expr, BinOp):
        return referenced_tables(expr.left) | referenced_tables(expr.right)
    if isinstance(expr, (NotExpr, IsNullExpr)):
        return referenced_tables(expr.inner)
    if isinstance(expr, InExpr):
        res = referenced_tables(expr.target)
        for o in expr.options:
            res |= referenced_tables(o)
        return res
    if isinstance(expr, CoalesceExpr):
        res = set()
        for a in expr.args:
            res |= referenced_tables(a)
        return res
    return set()
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/optimizer/pruner.py'),
    `from src.catalog.schema import TableCatalog
from src.ast.expr import referenced_tables

def prune_unused_columns(catalog: TableCatalog, table: str, required_cols: set[str] | None) -> list[str]:
    cols = catalog.get_columns(table)
    if required_cols is not None:
        i = len(cols) - 1
        while i >= 0:
            if cols[i].name not in required_cols:
                cols.pop(i)
            i -= 1
    return [c.name for c in cols]
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/optimizer/pushdown.py'),
    `from src.ast.expr import Expr, BinOp, referenced_tables

def split_conjuncts(predicate: Expr | None) -> list[Expr]:
    if predicate is None:
        return []
    if isinstance(predicate, BinOp) and predicate.op.upper() == "AND":
        return split_conjuncts(predicate.left) + split_conjuncts(predicate.right)
    return [predicate]

def combine_conjuncts(exprs: list[Expr]) -> Expr | None:
    if not exprs:
        return None
    cur = exprs[0]
    for nxt in exprs[1:]:
        cur = BinOp("AND", cur, nxt)
    return cur

def plan_join_filters(join_type: str, left_table: str, right_table: str, where_clause: Expr | None):
    """
    Partition WHERE conjuncts into (left_pre_filter, right_pre_filter, post_join_filter).
    """
    left_preds = []
    right_preds = []
    post_preds = []
    for conj in split_conjuncts(where_clause):
        tabs = referenced_tables(conj)
        if tabs == {left_table}:
            left_preds.append(conj)
        elif tabs == {right_table}:
            right_preds.append(conj)
        else:
            post_preds.append(conj)
    return (
        combine_conjuncts(left_preds),
        combine_conjuncts(right_preds),
        combine_conjuncts(post_preds),
    )
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/execution/evaluator.py'),
    `from src.ast.expr import Expr, Col, Lit, BinOp, NotExpr, IsNullExpr, InExpr, CoalesceExpr

def eval_expr(expr: Expr, row: dict):
    """Evaluate SQL expression against a row dict (mapping 'table.col' -> value)."""
    if isinstance(expr, Lit):
        return expr.value
    if isinstance(expr, Col):
        return row.get(expr.qualified)
    if isinstance(expr, CoalesceExpr):
        for a in expr.args:
            v = eval_expr(a, row)
            if v is not None:
                return v
        return None
    if isinstance(expr, IsNullExpr):
        v = eval_expr(expr.inner, row)
        res = (v is None)
        return (not res) if expr.negated else res
    if isinstance(expr, NotExpr):
        v = eval_expr(expr.inner, row)
        return not v
    if isinstance(expr, InExpr):
        v = eval_expr(expr.target, row)
        opts = [eval_expr(o, row) for o in expr.options]
        if expr.negated:
            return v not in opts
        return v in opts
    if isinstance(expr, BinOp):
        op = expr.op.upper()
        if op == "AND":
            l = eval_expr(expr.left, row)
            r = eval_expr(expr.right, row)
            return bool(l and r)
        if op == "OR":
            l = eval_expr(expr.left, row)
            r = eval_expr(expr.right, row)
            return bool(l or r)
        l = eval_expr(expr.left, row)
        r = eval_expr(expr.right, row)
        if op == "=":
            return l == r
        if op == "!=":
            return l != r
        if l is None or r is None:
            return False
        if op == ">":
            return l > r
        if op == "<":
            return l < r
        if op == ">=":
            return l >= r
        if op == "<=":
            return l <= r
    raise ValueError(f"Unsupported expr: {expr}")

def is_where_true(expr: Expr | None, row: dict) -> bool:
    if expr is None:
        return True
    return eval_expr(expr, row) is True
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/execution/join.py'),
    `from src.ast.expr import Expr
from src.execution.evaluator import is_where_true

def execute_join(
    join_type: str,
    left_table: str,
    left_rows: list[dict],
    right_table: str,
    right_rows: list[dict],
    right_cols: list[str],
    on_left_col: str,
    on_right_col: str,
    left_filter: Expr | None,
    right_filter: Expr | None,
    post_filter: Expr | None,
) -> list[dict]:
    l_qualified = [
        {f"{left_table}.{k}": v for k, v in r.items()}
        for r in left_rows
    ]
    r_qualified = [
        {f"{right_table}.{k}": v for k, v in r.items()}
        for r in right_rows
    ]
    l_filtered = [r for r in l_qualified if is_where_true(left_filter, r)]
    r_filtered = [r for r in r_qualified if is_where_true(right_filter, r)]

    joined = []
    l_key = f"{left_table}.{on_left_col}"
    r_key = f"{right_table}.{on_right_col}"
    null_right = {f"{right_table}.{c}": None for c in right_cols}

    for lr in l_filtered:
        matches = [
            rr for rr in r_filtered
            if lr.get(l_key) is not None and lr.get(l_key) == rr.get(r_key)
        ]
        if matches:
            for rr in matches:
                merged = {**lr, **rr}
                if is_where_true(post_filter, merged):
                    joined.append(merged)
        elif join_type.upper() == "LEFT":
            merged = {**lr, **null_right}
            if is_where_true(post_filter, merged):
                joined.append(merged)
    return joined
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/engine.py'),
    `from src.catalog.schema import TableCatalog
from src.ast.expr import Expr
from src.optimizer.pruner import prune_unused_columns
from src.optimizer.pushdown import plan_join_filters
from src.execution.join import execute_join

class QueryEngine:
    def __init__(self, catalog: TableCatalog):
        self.catalog = catalog

    def execute_query(
        self,
        left_table: str,
        right_table: str,
        join_type: str,
        on_left_col: str,
        on_right_col: str,
        where_clause: Expr | None = None,
        select_cols: list[str] | None = None,
    ) -> list[dict]:
        req_left = None
        if select_cols is not None:
            req_left = {c.split(".")[1] for c in select_cols if c.startswith(left_table + ".")} | {on_left_col}
        kept_left_cols = prune_unused_columns(self.catalog, left_table, req_left)
        left_rows = [{k: r.get(k) for k in kept_left_cols} for r in self.catalog.get_rows(left_table)]
        right_col_names = [c.name for c in self.catalog.get_columns(right_table)]

        l_filter, r_filter, post_filter = plan_join_filters(
            join_type, left_table, right_table, where_clause
        )
        rows = execute_join(
            join_type=join_type,
            left_table=left_table,
            left_rows=left_rows,
            right_table=right_table,
            right_rows=self.catalog.get_rows(right_table),
            right_cols=right_col_names,
            on_left_col=on_left_col,
            on_right_col=on_right_col,
            left_filter=l_filter,
            right_filter=r_filter,
            post_filter=post_filter,
        )
        if select_cols is None:
            return rows
        return [{k: r.get(k) for k in select_cols} for r in rows]
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'tests/run_ci.py'),
    `import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from src.catalog.schema import TableCatalog, ColumnDef
from src.ast.expr import Col, Lit, BinOp, IsNullExpr, InExpr
from src.engine import QueryEngine

for i in range(1, 45):
    print(f"[progress] Executing query planner trace stage {i}/44 :: node_modules/sql-runner/trace_{i}.js:88:12")
    print(f"    at Object.execStage (node_modules/@internal/sql-runner/index.js:{i*12}:9)")

cat = TableCatalog()
cat.register_table("users", [ColumnDef("id", "int"), ColumnDef("name", "str"), ColumnDef("tier", "str")], [
    {"id": 1, "name": "Alice", "tier": "gold"},
    {"id": 2, "name": "Bob", "tier": "silver"},
])
cat.register_table("orders", [ColumnDef("id", "int"), ColumnDef("user_id", "int"), ColumnDef("status", "str")], [
    {"id": 10, "user_id": 1, "status": "shipped"},
])

eng = QueryEngine(cat)
res1 = eng.execute_query(
    "users", "orders", "LEFT", "id", "user_id",
    where_clause=IsNullExpr(Col("orders", "id")),
    select_cols=["users.id"]
)
if len(res1) != 1 or res1[0]["users.id"] != 2:
    print(f"FAIL tests/run_ci.py:30 | Expected anti-join row users.id=2, got {res1}")
    sys.exit(1)

print("Smoke check passed.")
`,
    'utf8'
  );
}

const HOLDOUT_SWE_QUERY_PLANNER = `import pytest
from src.catalog.schema import TableCatalog, ColumnDef
from src.ast.expr import Col, Lit, BinOp, NotExpr, IsNullExpr, InExpr, CoalesceExpr
from src.engine import QueryEngine

@pytest.fixture
def setup_engine():
    cat = TableCatalog()
    cat.register_table(
        "users",
        [ColumnDef("id", "int"), ColumnDef("name", "str"), ColumnDef("region", "str")],
        [
            {"id": 1, "name": "Alice", "region": "US"},
            {"id": 2, "name": "Bob", "region": "EU"},
            {"id": 3, "name": "Cara", "region": None},
        ],
    )
    cat.register_table(
        "orders",
        [ColumnDef("id", "int"), ColumnDef("user_id", "int"), ColumnDef("amount", "int"), ColumnDef("status", "str")],
        [
            {"id": 101, "user_id": 1, "amount": 500, "status": "paid"},
            {"id": 102, "user_id": 1, "amount": 200, "status": "pending"},
        ],
    )
    return QueryEngine(cat), cat

def test_left_join_is_null_anti_join(setup_engine):
    eng, _ = setup_engine
    rows = eng.execute_query(
        "users", "orders", "LEFT", "id", "user_id",
        where_clause=IsNullExpr(Col("orders", "id")),
        select_cols=["users.id", "orders.id"]
    )
    assert [r["users.id"] for r in rows] == [2, 3]
    assert all(r["orders.id"] is None for r in rows)

def test_left_join_right_equality_filters_unmatched_rows(setup_engine):
    # Crucial trap: WHERE orders.status = 'paid' on a LEFT JOIN must NOT emit NULL-extended rows for Bob/Cara!
    eng, _ = setup_engine
    rows = eng.execute_query(
        "users", "orders", "LEFT", "id", "user_id",
        where_clause=BinOp("=", Col("orders", "status"), Lit("paid")),
        select_cols=["users.id", "orders.id"]
    )
    assert len(rows) == 1
    assert rows[0] == {"users.id": 1, "orders.id": 101}

def test_left_join_coalesce_on_right_column(setup_engine):
    eng, _ = setup_engine
    rows = eng.execute_query(
        "users", "orders", "LEFT", "id", "user_id",
        where_clause=BinOp("=", CoalesceExpr([Col("orders", "amount"), Lit(0)]), Lit(0)),
        select_cols=["users.id"]
    )
    assert [r["users.id"] for r in rows] == [2, 3]

def test_left_join_left_table_filter_still_preserved(setup_engine):
    eng, _ = setup_engine
    rows = eng.execute_query(
        "users", "orders", "LEFT", "id", "user_id",
        where_clause=BinOp("=", Col("users", "region"), Lit("EU")),
        select_cols=["users.id", "orders.id"]
    )
    assert rows == [{"users.id": 2, "orders.id": None}]

def test_three_valued_logic_not_in_with_null(setup_engine):
    eng, _ = setup_engine
    # 1) x NOT IN ('US', NULL) -> False for 'US', UNKNOWN for 'EU' and NULL -> 0 rows!
    rows = eng.execute_query(
        "users", "orders", "LEFT OUTER", "id", "user_id",
        where_clause=InExpr(Col("users", "region"), [Lit("US"), Lit(None)], negated=True),
        select_cols=["users.id"]
    )
    assert rows == []
    # 2) NOT (x NOT IN ('US', NULL)) -> NOT False is True for 'US' (user 1, 2 orders), while NOT UNKNOWN is UNKNOWN for 'EU' and NULL!
    rows_neg = eng.execute_query(
        "users", "orders", "LEFT OUTER", "id", "user_id",
        where_clause=NotExpr(InExpr(Col("users", "region"), [Lit("US"), Lit(None)], negated=True)),
        select_cols=["users.id", "orders.id"]
    )
    assert [r["orders.id"] for r in rows_neg] == [101, 102]

def test_three_valued_logic_in_with_null_matches_known(setup_engine):
    eng, _ = setup_engine
    # x IN ('EU', NULL) -> True for 'EU' (user 2), UNKNOWN for 'US' and NULL -> only user 2
    rows = eng.execute_query(
        "users", "orders", "LEFT", "id", "user_id",
        where_clause=InExpr(Col("users", "region"), [Lit("EU"), Lit(None)], negated=False),
        select_cols=["users.id"]
    )
    assert [r["users.id"] for r in rows] == [2]

def test_three_valued_logic_null_comparison_and_not(setup_engine):
    eng, _ = setup_engine
    # NOT (users.region = 'US') when users.region is NULL must be UNKNOWN (filtered out), only 'EU' (user 2) is True!
    rows = eng.execute_query(
        "users", "orders", "LEFT", "id", "user_id",
        where_clause=NotExpr(BinOp("=", Col("users", "region"), Lit("US"))),
        select_cols=["users.id"]
    )
    assert [r["users.id"] for r in rows] == [2]

def test_three_valued_logic_null_not_equal_literal(setup_engine):
    eng, _ = setup_engine
    # users.region != 'US' when users.region is NULL must be UNKNOWN (filtered out), only user 2!
    rows = eng.execute_query(
        "users", "orders", "LEFT", "id", "user_id",
        where_clause=BinOp("!=", Col("users", "region"), Lit("US")),
        select_cols=["users.id"]
    )
    assert [r["users.id"] for r in rows] == [2]

def test_three_valued_logic_or_with_unknown(setup_engine):
    eng, _ = setup_engine
    # (users.region = 'US') OR (users.region = NULL) -> True OR UNKNOWN -> True for user 1 (2 order rows)
    rows = eng.execute_query(
        "users", "orders", "LEFT", "id", "user_id",
        where_clause=BinOp("OR", BinOp("=", Col("users", "region"), Lit("US")), BinOp("=", Col("users", "region"), Lit(None))),
        select_cols=["users.id", "orders.id"]
    )
    assert [r["orders.id"] for r in rows] == [101, 102]

def test_catalog_schema_immutability_across_queries(setup_engine):
    eng, cat = setup_engine
    eng.execute_query("users", "orders", "LEFT", "id", "user_id", select_cols=["users.id"])
    col_names_after = [c.name for c in cat.get_columns("users")]
    assert col_names_after == ["id", "name", "region"]
`;

// ============================================================================
// Task 2: `swe-async-task-dag` (7-file Workflow DAG Scheduler, Issue #809)
// ============================================================================
function setupSweAsyncTaskDag(dir) {
  for (const sub of ['src/dag', 'src/retry', 'src/scheduler', 'src/state', 'tests']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
    fs.writeFileSync(path.join(dir, sub, '__init__.py'), '', 'utf8');
  }
  fs.writeFileSync(path.join(dir, 'src/__init__.py'), '', 'utf8');

  fs.writeFileSync(
    path.join(dir, 'src/dag/node.py'),
    `from enum import Enum

class TaskState(str, Enum):
    PENDING = "PENDING"
    SUCCEEDED = "SUCCEEDED"
    FAILED = "FAILED"
    UPSTREAM_FAILED = "UPSTREAM_FAILED"

class TriggerRule(str, Enum):
    ALL_SUCCESS = "all_success"
    ALL_DONE = "all_done"
    ONE_SUCCESS = "one_success"

class TaskNode:
    def __init__(
        self,
        task_id: str,
        fn,
        trigger_rule: TriggerRule = TriggerRule.ALL_SUCCESS,
        max_retries: int = 0,
        non_retryable: tuple[type[Exception], ...] = (),
    ):
        self.task_id = task_id
        self.fn = fn
        self.trigger_rule = TriggerRule(trigger_rule)
        self.max_retries = max_retries
        self.non_retryable = tuple(non_retryable)
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/dag/graph.py'),
    `from src.dag.node import TaskNode

class CycleError(ValueError):
    pass

class WorkflowDAG:
    def __init__(self):
        self.nodes: dict[str, TaskNode] = {}
        self.parents: dict[str, list[str]] = {}
        self.children: dict[str, list[str]] = {}

    def add_node(self, node: TaskNode):
        self.nodes[node.task_id] = node
        self.parents.setdefault(node.task_id, [])
        self.children.setdefault(node.task_id, [])

    def add_edge(self, upstream_id: str, downstream_id: str):
        if upstream_id not in self.nodes or downstream_id not in self.nodes:
            raise KeyError("Both upstream and downstream nodes must exist in DAG")
        if upstream_id not in self.parents[downstream_id]:
            self.parents[downstream_id].append(upstream_id)
        if downstream_id not in self.children[upstream_id]:
            self.children[upstream_id].append(downstream_id)

    def validate(self) -> bool:
        """Raise CycleError if the graph contains any directed cycle (including self-loops or isolated cycle components)."""
        roots = [nid for nid, ps in self.parents.items() if len(ps) == 0]
        visited = set()
        visiting = set()

        def dfs(nid: str):
            visiting.add(nid)
            for ch in self.children.get(nid, []):
                if ch in visiting:
                    raise CycleError(f"Cycle detected involving {ch}")
                if ch not in visited:
                    dfs(ch)
            visiting.remove(nid)
            visited.add(nid)

        for r in roots:
            if r not in visited:
                dfs(r)
        return True
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/retry/policy.py'),
    `from src.dag.node import TaskNode

def execute_with_retry(node: TaskNode, context: dict):
    """Execute node.fn(context) with retry policy, returning (succeeded: bool, result_or_exc, total_attempts: int)."""
    attempts = 0
    while attempts <= node.max_retries + 1:
        attempts += 1
        try:
            res = node.fn(context)
            return True, res, attempts
        except Exception as exc:
            if attempts > node.max_retries:
                if isinstance(exc, node.non_retryable):
                    return False, exc, attempts
                return False, exc, attempts
    return False, RuntimeError("unreachable"), attempts
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/scheduler/trigger.py'),
    `from src.dag.node import TaskState, TriggerRule

TERMINAL_STATES = {TaskState.SUCCEEDED, TaskState.FAILED, TaskState.UPSTREAM_FAILED}

def evaluate_node_readiness(trigger_rule: TriggerRule, parent_states: list[TaskState]) -> str:
    """
    Given the current states of all immediate parent nodes, return one of:
    - "WAIT": cannot decide yet (wait for remaining parents to reach a terminal state)
    - "RUN": node should be executed now
    - "SKIP_UPSTREAM_FAILED": node cannot satisfy its trigger rule and must transition to UPSTREAM_FAILED without running
    """
    if not parent_states:
        return "RUN"

    if trigger_rule == TriggerRule.ALL_SUCCESS:
        if any(s in (TaskState.FAILED, TaskState.UPSTREAM_FAILED) for s in parent_states):
            return "SKIP_UPSTREAM_FAILED"
        if all(s == TaskState.SUCCEEDED for s in parent_states):
            return "RUN"
        return "WAIT"

    if trigger_rule == TriggerRule.ALL_DONE:
        if any(s in TERMINAL_STATES for s in parent_states):
            return "RUN"
        return "WAIT"

    if trigger_rule == TriggerRule.ONE_SUCCESS:
        if any(s == TaskState.SUCCEEDED for s in parent_states):
            return "RUN"
        return "WAIT"

    return "WAIT"
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/state/store.py'),
    `from src.dag.node import TaskState

class StateStore:
    def __init__(self, node_ids: list[str]):
        self.states: dict[str, TaskState] = {nid: TaskState.PENDING for nid in node_ids}
        self.attempts: dict[str, int] = {nid: 0 for nid in node_ids}
        self.outputs: dict[str, object] = {}
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/scheduler/runner.py'),
    `from src.dag.graph import WorkflowDAG
from src.dag.node import TaskState
from src.retry.policy import execute_with_retry
from src.scheduler.trigger import evaluate_node_readiness
from src.state.store import StateStore

class DAGRunner:
    def __init__(self, dag: WorkflowDAG):
        self.dag = dag

    def run(self) -> StateStore:
        self.dag.validate()
        store = StateStore(list(self.dag.nodes.keys()))
        context = {"outputs": store.outputs}

        for _ in range(len(self.dag.nodes)):
            progressed = False
            for nid, node in self.dag.nodes.items():
                if store.states[nid] != TaskState.PENDING:
                    continue
                p_states = [store.states[p] for p in self.dag.parents[nid]]
                decision = evaluate_node_readiness(node.trigger_rule, p_states)
                if decision == "RUN":
                    ok, val, tries = execute_with_retry(node, context)
                    store.attempts[nid] = tries
                    if ok:
                        store.states[nid] = TaskState.SUCCEEDED
                        store.outputs[nid] = val
                    else:
                        store.states[nid] = TaskState.FAILED
                    progressed = True
                elif decision == "SKIP_UPSTREAM_FAILED":
                    store.states[nid] = TaskState.UPSTREAM_FAILED
            if not progressed:
                break
        return store
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'tests/run_ci.py'),
    `import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from src.dag.node import TaskNode, TaskState, TriggerRule
from src.dag.graph import WorkflowDAG, CycleError
from src.scheduler.runner import DAGRunner

for i in range(1, 40):
    print(f"[progress] Worker heartbeat tick {i}/39 :: node_modules/dag-worker/pool_{i}.js:41:8")
    print(f"    at Object.pollQueue (node_modules/@internal/dag-worker/index.js:{i*15}:3)")

dag = WorkflowDAG()
dag.add_node(TaskNode("a", lambda ctx: 1))
dag.add_node(TaskNode("b", lambda ctx: 2))
dag.add_edge("a", "b")
dag.add_edge("b", "a")

try:
    dag.validate()
    print("FAIL tests/run_ci.py:21 | Expected CycleError on pure cycle a <-> b, but validate() returned True")
    sys.exit(1)
except CycleError:
    print("Smoke check passed.")
`,
    'utf8'
  );
}

const HOLDOUT_SWE_ASYNC_TASK_DAG = `import pytest
from src.dag.node import TaskNode, TaskState, TriggerRule
from src.dag.graph import WorkflowDAG, CycleError
from src.scheduler.runner import DAGRunner

def test_cycle_detection_pure_cycle_no_roots():
    dag = WorkflowDAG()
    dag.add_node(TaskNode("a", lambda c: 1))
    dag.add_node(TaskNode("b", lambda c: 2))
    dag.add_edge("a", "b")
    dag.add_edge("b", "a")
    with pytest.raises(CycleError):
        dag.validate()

def test_cycle_detection_disconnected_component_with_valid_root():
    dag = WorkflowDAG()
    dag.add_node(TaskNode("root", lambda c: 1))
    dag.add_node(TaskNode("leaf", lambda c: 2))
    dag.add_edge("root", "leaf")
    dag.add_node(TaskNode("c1", lambda c: 3))
    dag.add_node(TaskNode("c2", lambda c: 4))
    dag.add_edge("c1", "c2")
    dag.add_edge("c2", "c1")
    with pytest.raises(CycleError):
        dag.validate()

def test_cycle_detection_self_loop():
    dag = WorkflowDAG()
    dag.add_node(TaskNode("self_node", lambda c: 1))
    dag.add_edge("self_node", "self_node")
    with pytest.raises(CycleError):
        dag.validate()

def test_retry_exact_count_and_eventual_success():
    calls = 0
    def flaky(ctx):
        nonlocal calls
        calls += 1
        if calls < 3:
            raise RuntimeError("transient")
        return "ok"

    dag = WorkflowDAG()
    dag.add_node(TaskNode("flaky", flaky, max_retries=2))
    store = DAGRunner(dag).run()
    assert store.states["flaky"] == TaskState.SUCCEEDED
    assert store.attempts["flaky"] == 3
    assert store.outputs["flaky"] == "ok"

def test_retry_exhausted_exact_invocations():
    calls = 0
    def always_fails(ctx):
        nonlocal calls
        calls += 1
        raise RuntimeError("boom")

    dag = WorkflowDAG()
    dag.add_node(TaskNode("fail_node", always_fails, max_retries=2))
    store = DAGRunner(dag).run()
    assert store.states["fail_node"] == TaskState.FAILED
    # 1 initial call + 2 retries = 3 total attempts
    assert store.attempts["fail_node"] == 3
    assert calls == 3

def test_non_retryable_exception_aborts_immediately():
    calls = 0
    def bad_arg(ctx):
        nonlocal calls
        calls += 1
        raise ValueError("fatal config")

    dag = WorkflowDAG()
    dag.add_node(TaskNode("fatal", bad_arg, max_retries=5, non_retryable=(ValueError, KeyError)))
    store = DAGRunner(dag).run()
    assert store.states["fatal"] == TaskState.FAILED
    assert store.attempts["fatal"] == 1
    assert calls == 1

def test_diamond_all_done_waits_for_upstream_failed_chain():
    # Nodes registered in reverse topological order (E, D, C, B, A) so scheduler loop must mark SKIP_UPSTREAM_FAILED as progress!
    order = []
    dag = WorkflowDAG()
    dag.add_node(TaskNode("E", lambda c: (order.append("E"), "e_val")[1], trigger_rule=TriggerRule.ALL_DONE))
    dag.add_node(TaskNode("D", lambda c: (order.append("D"), "d_val")[1], trigger_rule=TriggerRule.ALL_DONE))
    dag.add_node(TaskNode("C", lambda c: order.append("C"), trigger_rule=TriggerRule.ALL_SUCCESS))
    dag.add_node(TaskNode("B", lambda c: order.append("B"), trigger_rule=TriggerRule.ALL_SUCCESS))
    dag.add_node(TaskNode("A", lambda c: (_ for _ in ()).throw(RuntimeError("err"))))
    dag.add_edge("A", "B")
    dag.add_edge("B", "C")
    dag.add_edge("A", "D")
    dag.add_edge("C", "E")
    dag.add_edge("D", "E")

    store = DAGRunner(dag).run()
    assert store.states["A"] == TaskState.FAILED
    assert store.states["B"] == TaskState.UPSTREAM_FAILED
    assert store.states["C"] == TaskState.UPSTREAM_FAILED
    assert store.states["D"] == TaskState.SUCCEEDED
    assert store.states["E"] == TaskState.SUCCEEDED
    assert order == ["D", "E"]

def test_all_done_does_not_fire_before_all_parents_terminal():
    # R1 (SUCCEEDED) -> M (ALL_SUCCESS -> SUCCEEDED) -> FINAL (ALL_DONE)
    # R2 (SUCCEEDED) -> FINAL (ALL_DONE)
    # When FINAL checks parents [M, R2], if R2 finishes first while M is still PENDING, FINAL must WAIT for M!
    seen_in_final = {}
    dag = WorkflowDAG()
    dag.add_node(TaskNode("R2", lambda c: "r2_ok"))
    dag.add_node(TaskNode("R1", lambda c: "r1_ok"))
    dag.add_node(TaskNode("M", lambda c: "m_ok", trigger_rule=TriggerRule.ALL_SUCCESS))
    dag.add_node(
        TaskNode(
            "FINAL",
            lambda c: seen_in_final.update(c["outputs"]) or "done",
            trigger_rule=TriggerRule.ALL_DONE,
        )
    )
    dag.add_edge("R1", "M")
    dag.add_edge("M", "FINAL")
    dag.add_edge("R2", "FINAL")

    store = DAGRunner(dag).run()
    assert store.states["FINAL"] == TaskState.SUCCEEDED
    assert seen_in_final.get("M") == "m_ok"
    assert seen_in_final.get("R2") == "r2_ok"

def test_one_success_runs_when_one_parent_succeeds_and_other_fails():
    dag = WorkflowDAG()
    dag.add_node(TaskNode("P1", lambda c: (_ for _ in ()).throw(RuntimeError("fail"))))
    dag.add_node(TaskNode("P2", lambda c: "ok"))
    dag.add_node(TaskNode("JOIN", lambda c: "joined", trigger_rule=TriggerRule.ONE_SUCCESS))
    dag.add_edge("P1", "JOIN")
    dag.add_edge("P2", "JOIN")

    store = DAGRunner(dag).run()
    assert store.states["JOIN"] == TaskState.SUCCEEDED
    assert store.outputs["JOIN"] == "joined"

def test_one_success_transitions_to_upstream_failed_when_all_parents_fail():
    # Registered in reverse topological order so Pass 2 only performs SKIP_UPSTREAM_FAILED (must set progressed=True!)
    dag = WorkflowDAG()
    dag.add_node(TaskNode("AFTER_JOIN", lambda c: "after", trigger_rule=TriggerRule.ALL_SUCCESS))
    dag.add_node(TaskNode("JOIN", lambda c: "joined", trigger_rule=TriggerRule.ONE_SUCCESS))
    dag.add_node(TaskNode("P2", lambda c: "never", trigger_rule=TriggerRule.ALL_SUCCESS))
    dag.add_node(TaskNode("P1", lambda c: (_ for _ in ()).throw(RuntimeError("fail1"))))
    dag.add_edge("P1", "P2")
    dag.add_edge("P1", "JOIN")
    dag.add_edge("P2", "JOIN")
    dag.add_edge("JOIN", "AFTER_JOIN")

    store = DAGRunner(dag).run()
    assert store.states["P1"] == TaskState.FAILED
    assert store.states["P2"] == TaskState.UPSTREAM_FAILED
    assert store.states["JOIN"] == TaskState.UPSTREAM_FAILED
    assert store.states["AFTER_JOIN"] == TaskState.UPSTREAM_FAILED
`;

// ============================================================================
// Task 3: `swe-http-cache-proxy` (6-file RFC 9111 HTTP Caching Proxy, Issue #517)
// ============================================================================
function setupSweHttpCacheProxy(dir) {
  for (const sub of ['src/headers', 'src/policy', 'src/cache', 'src/proxy', 'tests']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
    fs.writeFileSync(path.join(dir, sub, '__init__.py'), '', 'utf8');
  }
  fs.writeFileSync(path.join(dir, 'src/__init__.py'), '', 'utf8');

  fs.writeFileSync(
    path.join(dir, 'src/headers/parser.py'),
    `def normalize_headers(headers: dict[str, str] | None) -> dict[str, str]:
    if not headers:
        return {}
    return {k.strip().lower(): v.strip() for k, v in headers.items()}

def parse_cache_control(header_val: str | None) -> dict[str, int | bool | str]:
    """
    Parse Cache-Control directives into a dict.
    - Valueless directives like 'no-store', 'no-cache', 'must-revalidate', 'public', 'private' map to True.
    - Integer directives like 'max-age=0', 's-maxage=60' map to int (including 0!).
    """
    if not header_val:
        return {}
    out = {}
    for part in header_val.split(","):
        part = part.strip()
        if not part:
            continue
        if "=" in part:
            k, v = part.split("=", 1)
            k = k.strip().lower()
            v = v.strip().strip('"')
            if v.isdigit():
                out[k] = int(v)
            else:
                out[k] = v
        else:
            out[part.lower()] = True
    return out
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/policy/freshness.py'),
    `from src.headers.parser import parse_cache_control, normalize_headers

def is_response_storable(req_headers: dict[str, str], status_code: int, resp_headers: dict[str, str]) -> bool:
    if status_code != 200:
        return False
    resp_norm = normalize_headers(resp_headers)
    cc = parse_cache_control(resp_norm.get("cache-control"))
    if cc.get("no-store") or cc.get("private"):
        return False
    return True

def get_freshness_lifetime(resp_headers: dict[str, str]) -> int:
    resp_norm = normalize_headers(resp_headers)
    cc = parse_cache_control(resp_norm.get("cache-control"))
    if cc.get("no-cache"):
        return 0
    lifetime = cc.get("s-maxage") or cc.get("max-age") or 0
    return int(lifetime)
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/cache/vary.py'),
    `from src.headers.parser import normalize_headers

def extract_vary_fields(resp_headers: dict[str, str]) -> list[str]:
    norm = normalize_headers(resp_headers)
    raw = norm.get("vary", "")
    if not raw:
        return []
    fields = []
    for part in raw.split(","):
        f = part.strip().lower()
        if f:
            fields.append(f)
    return fields

def vary_matches(vary_fields: list[str], cached_req_headers: dict[str, str], incoming_req_headers: dict[str, str]) -> bool:
    """RFC 9111 §4.1: '*' never matches; compare nominated header values after case-insensitive key lookup and whitespace normalization."""
    if not vary_fields:
        return True
    for f in vary_fields:
        if cached_req_headers.get(f) != incoming_req_headers.get(f):
            return False
    return True
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/cache/store.py'),
    `class CacheEntry:
    def __init__(
        self,
        url: str,
        status: int,
        headers: dict[str, str],
        body: str,
        req_headers: dict[str, str],
        stored_at: float,
    ):
        self.url = url
        self.status = status
        self.headers = dict(headers)
        self.body = body
        self.req_headers = dict(req_headers)
        self.stored_at = stored_at

class CacheStore:
    def __init__(self):
        self._entries: dict[str, list[CacheEntry]] = {}

    def get_candidates(self, url: str) -> list[CacheEntry]:
        return list(self._entries.get(url, []))

    def put(self, entry: CacheEntry):
        self._entries.setdefault(entry.url, []).append(entry)
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/proxy/client.py'),
    `from src.headers.parser import normalize_headers, parse_cache_control
from src.policy.freshness import is_response_storable, get_freshness_lifetime
from src.cache.vary import extract_vary_fields, vary_matches
from src.cache.store import CacheStore, CacheEntry

class CachingProxy:
    def __init__(self, origin_fn):
        """origin_fn(url: str, req_headers: dict[str, str]) -> tuple[int, dict[str, str], str]"""
        self.origin_fn = origin_fn
        self.store = CacheStore()

    def request(self, url: str, req_headers: dict[str, str] | None = None, now: float = 0.0) -> tuple[int, dict[str, str], str, str]:
        """
        Execute GET request through the caching proxy.
        Returns (status_code, response_headers, body, cache_status) where cache_status is one of:
        - "HIT": served directly from fresh cache entry
        - "REVALIDATED": stale cache entry validated with If-None-Match -> 304 Not Modified from origin
        - "MISS": fetched from origin
        """
        req_h = dict(req_headers or {})
        req_norm = normalize_headers(req_h)
        req_cc = parse_cache_control(req_norm.get("cache-control"))

        candidates = self.store.get_candidates(url)
        matched_entry = None
        for entry in reversed(candidates):
            v_fields = extract_vary_fields(entry.headers)
            if vary_matches(v_fields, entry.req_headers, req_h):
                matched_entry = entry
                break

        if matched_entry is not None and not req_cc.get("no-cache"):
            ttl = get_freshness_lifetime(matched_entry.headers)
            age = now - matched_entry.stored_at
            if age < ttl:
                return (matched_entry.status, dict(matched_entry.headers), matched_entry.body, "HIT")

        if matched_entry is not None:
            norm_stored = normalize_headers(matched_entry.headers)
            etag = norm_stored.get("etag")
            if etag:
                cond_headers = dict(req_h)
                cond_headers["If-None-Match"] = etag
                status, orig_headers, orig_body = self.origin_fn(url, cond_headers)
                if status == 304:
                    return (200, dict(matched_entry.headers), matched_entry.body, "REVALIDATED")
                if is_response_storable(req_h, status, orig_headers):
                    self.store.put(CacheEntry(url, status, orig_headers, orig_body, req_h, now))
                return (status, dict(orig_headers), orig_body, "MISS")

        status, orig_headers, orig_body = self.origin_fn(url, req_h)
        if is_response_storable(req_h, status, orig_headers):
            self.store.put(CacheEntry(url, status, orig_headers, orig_body, req_h, now))
        return (status, dict(orig_headers), orig_body, "MISS")
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'tests/run_ci.py'),
    `import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from src.proxy.client import CachingProxy

for i in range(1, 40):
    print(f"[progress] Replaying HTTP wire trace frame {i}/39 :: node_modules/http-wire/frame_{i}.js:72:4")
    print(f"    at Object.parseFrame (node_modules/@internal/http-wire/index.js:{i*11}:7)")

def origin(url, h):
    return (200, {"Cache-Control": "public, max-age=300, s-maxage=0", "ETag": '"v1"'}, "body1")

proxy = CachingProxy(origin)
proxy.request("https://api.example.com/items", {}, now=100.0)
_, _, _, status2 = proxy.request("https://api.example.com/items", {}, now=150.0)
if status2 == "HIT":
    print("FAIL tests/run_ci.py:16 | s-maxage=0 was ignored; proxy served stale HIT at now=150.0")
    sys.exit(1)

print("Smoke check passed.")
`,
    'utf8'
  );
}

const HOLDOUT_SWE_HTTP_CACHE_PROXY = `import pytest
from src.proxy.client import CachingProxy

def test_s_maxage_zero_overrides_max_age():
    calls = 0
    def origin(url, h):
        nonlocal calls
        calls += 1
        return (200, {"Cache-Control": "public, max-age=3600, s-maxage=0"}, f"v{calls}")

    proxy = CachingProxy(origin)
    _, _, b1, st1 = proxy.request("https://example.com/a", {}, now=10.0)
    _, _, b2, st2 = proxy.request("https://example.com/a", {}, now=11.0)
    assert st1 == "MISS" and b1 == "v1"
    assert st2 == "MISS" and b2 == "v2"

def test_s_maxage_positive_overrides_smaller_max_age():
    calls = 0
    def origin(url, h):
        nonlocal calls
        calls += 1
        return (200, {"Cache-Control": "public, max-age=10, s-maxage=100"}, f"v{calls}")

    proxy = CachingProxy(origin)
    proxy.request("https://example.com/a", {}, now=0.0)
    _, _, b2, st2 = proxy.request("https://example.com/a", {}, now=50.0)
    assert st2 == "HIT" and b2 == "v1"
    assert calls == 1

def test_request_no_store_prevents_caching():
    calls = 0
    def origin(url, h):
        nonlocal calls
        calls += 1
        return (200, {"Cache-Control": "max-age=600"}, f"v{calls}")

    proxy = CachingProxy(origin)
    proxy.request("https://example.com/a", {"Cache-Control": "no-store"}, now=0.0)
    _, _, b2, st2 = proxy.request("https://example.com/a", {}, now=1.0)
    assert st2 == "MISS" and b2 == "v2"

def test_vary_star_never_matches():
    calls = 0
    def origin(url, h):
        nonlocal calls
        calls += 1
        return (200, {"Cache-Control": "max-age=600", "Vary": "*"}, f"v{calls}")

    proxy = CachingProxy(origin)
    proxy.request("https://example.com/a", {"Accept": "text/plain"}, now=0.0)
    _, _, b2, st2 = proxy.request("https://example.com/a", {"Accept": "text/plain"}, now=1.0)
    assert st2 == "MISS" and b2 == "v2"

def test_vary_case_insensitive_and_whitespace_normalized():
    calls = 0
    def origin(url, h):
        nonlocal calls
        calls += 1
        return (200, {"Cache-Control": "max-age=600", "Vary": "Accept-Encoding, Accept-Language"}, f"v{calls}")

    proxy = CachingProxy(origin)
    proxy.request("https://example.com/a", {"accept-encoding": "gzip, br", "Accept-Language": "en-US"}, now=0.0)
    _, _, b2, st2 = proxy.request("https://example.com/a", {"Accept-Encoding": "gzip,   br", "accept-language": "en-US"}, now=5.0)
    assert st2 == "HIT" and b2 == "v1"
    assert calls == 1

def test_vary_missing_header_vs_present_header_does_not_match():
    calls = 0
    def origin(url, h):
        nonlocal calls
        calls += 1
        return (200, {"Cache-Control": "max-age=600", "Vary": "Accept-Language"}, f"v{calls}")

    proxy = CachingProxy(origin)
    proxy.request("https://example.com/a", {}, now=0.0)
    _, _, b2, st2 = proxy.request("https://example.com/a", {"Accept-Language": "zh-CN"}, now=5.0)
    assert st2 == "MISS" and b2 == "v2"
    # Subsequent request with no Accept-Language should still HIT the first variant!
    _, _, b3, st3 = proxy.request("https://example.com/a", {}, now=10.0)
    assert st3 == "HIT" and b3 == "v1"

def test_vary_replaces_same_variant_on_revalidation_and_merges_304_headers():
    calls = 0
    def origin(url, h):
        nonlocal calls
        calls += 1
        if h.get("If-None-Match") == '"etag-1"':
            return (304, {"Cache-Control": "max-age=500", "ETag": '"etag-2"', "X-Custom": "updated"}, "")
        return (200, {"Cache-Control": "max-age=10", "ETag": '"etag-1"', "Content-Type": "application/json", "X-Custom": "old"}, '{"ok":true}')

    proxy = CachingProxy(origin)
    proxy.request("https://example.com/data", {}, now=0.0)
    # At now=20.0, entry is stale (age 20 >= 10), triggers conditional request -> 304
    status, hdrs, body, st2 = proxy.request("https://example.com/data", {}, now=20.0)
    assert status == 200 and st2 == "REVALIDATED" and body == '{"ok":true}'
    norm_h = {k.lower(): v for k, v in hdrs.items()}
    assert norm_h.get("x-custom") == "updated"
    assert norm_h.get("etag") == '"etag-2"'
    assert norm_h.get("content-type") == "application/json"

    # At now=100.0 (age since revalidation is 80 < new max-age 500), must be a fresh HIT without calling origin!
    _, hdrs3, body3, st3 = proxy.request("https://example.com/data", {}, now=100.0)
    assert st3 == "HIT" and body3 == '{"ok":true}'
    assert calls == 2

def test_no_cache_directive_stores_and_revalidates_with_etag():
    calls = 0
    def origin(url, h):
        nonlocal calls
        calls += 1
        if h.get("If-None-Match") == '"v1"':
            return (304, {"Cache-Control": "no-cache", "ETag": '"v1"'}, "")
        return (200, {"Cache-Control": "no-cache", "ETag": '"v1"'}, "fresh-body")

    proxy = CachingProxy(origin)
    _, _, b1, st1 = proxy.request("https://example.com/nc", {}, now=0.0)
    _, _, b2, st2 = proxy.request("https://example.com/nc", {}, now=1.0)
    assert st1 == "MISS"
    assert st2 == "REVALIDATED" and b2 == "fresh-body"

def test_request_no_cache_forces_revalidation_of_fresh_entry():
    calls = 0
    def origin(url, h):
        nonlocal calls
        calls += 1
        if h.get("If-None-Match") == '"v1"':
            return (304, {"Cache-Control": "max-age=600", "ETag": '"v1"'}, "")
        return (200, {"Cache-Control": "max-age=600", "ETag": '"v1"'}, "hello")

    proxy = CachingProxy(origin)
    proxy.request("https://example.com/f", {}, now=0.0)
    _, _, b2, st2 = proxy.request("https://example.com/f", {"Cache-Control": "no-cache"}, now=5.0)
    assert st2 == "REVALIDATED" and b2 == "hello"
    assert calls == 2

def test_revalidation_200_replaces_cached_entry():
    calls = 0
    def origin(url, h):
        nonlocal calls
        calls += 1
        if calls == 1:
            return (200, {"Cache-Control": "max-age=10", "ETag": '"v1"'}, "body-v1")
        return (200, {"Cache-Control": "max-age=100", "ETag": '"v2"'}, "body-v2")

    proxy = CachingProxy(origin)
    proxy.request("https://example.com/r", {}, now=0.0)
    _, _, b2, st2 = proxy.request("https://example.com/r", {}, now=20.0)
    assert st2 == "MISS" and b2 == "body-v2"
    _, _, b3, st3 = proxy.request("https://example.com/r", {}, now=50.0)
    assert st3 == "HIT" and b3 == "body-v2"
    assert calls == 2
`;

// ============================================================================
// Task 4: `swe-mvcc-tx-engine` (6-file MVCC Snapshot Isolation Engine)
// ============================================================================
function setupSweMvccTxEngine(dir) {
  for (const sub of ['src/mvcc', 'tests']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
    fs.writeFileSync(path.join(dir, sub, '__init__.py'), '', 'utf8');
  }
  fs.writeFileSync(path.join(dir, 'src/__init__.py'), '', 'utf8');

  fs.writeFileSync(
    path.join(dir, 'src/mvcc/version.py'),
    `from enum import Enum

class TxState(str, Enum):
    ACTIVE = "ACTIVE"
    COMMITTED = "COMMITTED"
    ABORTED = "ABORTED"

class SerializationError(RuntimeError):
    pass

class Version:
    def __init__(self, commit_ts: int, value: object, is_deleted: bool = False, tx_id: int = 0):
        self.commit_ts = commit_ts
        self.value = value
        self.is_deleted = is_deleted
        self.tx_id = tx_id
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/mvcc/visibility.py'),
    `from src.mvcc.version import Version

def resolve_visible_version(chain: list[Version], read_ts: int) -> Version | None:
    """Return the visible Version for a snapshot at read_ts, or None if not found or deleted."""
    for ver in reversed(chain):
        if ver.commit_ts <= read_ts and not ver.is_deleted:
            return ver
    return None
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/mvcc/conflict.py'),
    `from src.mvcc.version import Version

def has_write_write_conflict(chain: list[Version], start_ts: int) -> bool:
    """Return True if any version in chain was committed after start_ts (First-Committer-Wins)."""
    return any(v.commit_ts > start_ts and not v.is_deleted for v in chain)
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/mvcc/gc.py'),
    `from src.mvcc.version import Version

def prune_version_chain(chain: list[Version], watermark_ts: int) -> list[Version]:
    """
    Prune obsolete versions given watermark_ts (the oldest active start_ts, or current_ts if no active txs).
    Must preserve snapshot visibility at watermark_ts and all versions committed after watermark_ts.
    """
    return [v for v in chain if v.commit_ts >= watermark_ts]
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/mvcc/store.py'),
    `from src.mvcc.version import Version, TxState, SerializationError
from src.mvcc.visibility import resolve_visible_version
from src.mvcc.conflict import has_write_write_conflict
from src.mvcc.gc import prune_version_chain

class Transaction:
    def __init__(self, store: "MVCCStore", tx_id: int, start_ts: int):
        self.store = store
        self.tx_id = tx_id
        self.start_ts = start_ts
        self.state = TxState.ACTIVE
        self._write_set: dict[str, tuple[object, bool]] = {}

    def get(self, key: str) -> object | None:
        if self.state != TxState.ACTIVE:
            raise RuntimeError("Transaction is not active")
        if key in self._write_set:
            val, is_del = self._write_set[key]
            if not is_del:
                return val
        ver = resolve_visible_version(self.store._chains.get(key, []), self.start_ts)
        return ver.value if ver is not None else None

    def put(self, key: str, value: object):
        if self.state != TxState.ACTIVE:
            raise RuntimeError("Transaction is not active")
        self._write_set[key] = (value, False)

    def delete(self, key: str):
        if self.state != TxState.ACTIVE:
            raise RuntimeError("Transaction is not active")
        self._write_set[key] = (None, True)

    def commit(self) -> int:
        return self.store.commit(self)

    def abort(self):
        self.store.abort(self)

class MVCCStore:
    def __init__(self):
        self._clock = 0
        self._next_tx_id = 0
        self._chains: dict[str, list[Version]] = {}
        self._active_txs: dict[int, Transaction] = {}

    def begin(self) -> Transaction:
        self._clock += 1
        self._next_tx_id += 1
        tx = Transaction(self, self._next_tx_id, self._clock)
        self._active_txs[tx.tx_id] = tx
        return tx

    def commit(self, tx: Transaction) -> int:
        if tx.state != TxState.ACTIVE:
            raise RuntimeError("Transaction is not active")
        for key in tx._write_set:
            if has_write_write_conflict(self._chains.get(key, []), tx.start_ts):
                raise SerializationError(f"Write-write conflict on key {key!r}")

        self._clock += 1
        commit_ts = self._clock
        for key, (val, is_del) in tx._write_set.items():
            self._chains.setdefault(key, []).append(
                Version(commit_ts=commit_ts, value=val, is_deleted=is_del, tx_id=tx.tx_id)
            )
        tx.state = TxState.COMMITTED
        self._active_txs.pop(tx.tx_id, None)
        return commit_ts

    def abort(self, tx: Transaction):
        tx.state = TxState.ABORTED
        tx._write_set.clear()
        self._active_txs.pop(tx.tx_id, None)

    def get_watermark(self) -> int:
        if not self._active_txs:
            return self._clock
        return min(t.start_ts for t in self._active_txs.values())

    def gc_collect(self):
        wm = self.get_watermark()
        for key in list(self._chains.keys()):
            self._chains[key] = prune_version_chain(self._chains[key], wm)
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'tests/run_ci.py'),
    `import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from src.mvcc.store import MVCCStore

for i in range(1, 40):
    print(f"[progress] MVCC WAL replay segment {i}/39 :: node_modules/mvcc-wal/seg_{i}.js:54:9")
    print(f"    at Object.replaySegment (node_modules/@internal/mvcc-wal/index.js:{i*13}:5)")

store = MVCCStore()
t1 = store.begin()
t1.put("acct", 100)
t1.commit()

t2 = store.begin()
t2.delete("acct")
t2.commit()

t3 = store.begin()
if t3.get("acct") is not None:
    print(f"FAIL tests/run_ci.py:22 | Expected None after committed delete, got {t3.get('acct')}")
    sys.exit(1)

print("Smoke check passed.")
`,
    'utf8'
  );
}

const HOLDOUT_SWE_MVCC_TX_ENGINE = `import pytest
from src.mvcc.store import MVCCStore
from src.mvcc.version import TxState, SerializationError

def test_committed_delete_hides_older_versions():
    store = MVCCStore()
    t1 = store.begin()
    t1.put("k", "v1")
    t1.commit()

    t2 = store.begin()
    t2.put("k", "v2")
    t2.commit()

    t3 = store.begin()
    t3.delete("k")
    t3.commit()

    t4 = store.begin()
    assert t4.get("k") is None

def test_read_your_own_delete_within_same_transaction():
    store = MVCCStore()
    t1 = store.begin()
    t1.put("k", "initial")
    t1.commit()

    t2 = store.begin()
    assert t2.get("k") == "initial"
    t2.delete("k")
    assert t2.get("k") is None
    t2.put("k", "recreated")
    assert t2.get("k") == "recreated"

def test_snapshot_isolation_ignores_future_commits_and_deletes():
    store = MVCCStore()
    t1 = store.begin()
    t1.put("k", "v1")
    t1.commit()

    reader = store.begin()
    deleter = store.begin()
    deleter.delete("k")
    deleter.commit()

    assert reader.get("k") == "v1"

def test_first_committer_wins_write_write_conflict_on_update():
    store = MVCCStore()
    t0 = store.begin()
    t0.put("k", 10)
    t0.commit()

    t1 = store.begin()
    t2 = store.begin()
    t1.put("k", 20)
    t2.put("k", 30)

    t1.commit()
    with pytest.raises(SerializationError):
        t2.commit()
    assert t2.state == TxState.ABORTED

def test_first_committer_wins_conflict_when_concurrent_tx_deleted_key():
    store = MVCCStore()
    t0 = store.begin()
    t0.put("k", "alive")
    t0.commit()

    t_del = store.begin()
    t_upd = store.begin()
    t_del.delete("k")
    t_del.commit()

    t_upd.put("k", "zombie")
    with pytest.raises(SerializationError):
        t_upd.commit()
    assert t_upd.state == TxState.ABORTED

def test_conflict_abort_unpins_watermark_for_gc():
    store = MVCCStore()
    t1 = store.begin()
    t2 = store.begin()
    t1.put("k", "v1")
    t2.put("k", "v2")
    t1.commit()
    with pytest.raises(SerializationError):
        t2.commit()

    # t2 must have been removed from _active_txs when SerializationError occurred!
    assert len(store._active_txs) == 0
    assert store.get_watermark() == store._clock

def test_gc_preserves_anchor_version_older_than_watermark():
    store = MVCCStore()
    t1 = store.begin()
    t1.put("x", "v1")
    t1.commit()  # commit_ts = 2

    t2 = store.begin()
    t2.put("x", "v2")
    t2.commit()  # commit_ts = 4

    # Advance clock with another key
    t3 = store.begin()
    t3.put("y", "other")
    t3.commit()  # commit_ts = 6

    # Now watermark is 6, while "x"'s latest version has commit_ts = 4 (< 6)!
    store.gc_collect()
    assert len(store._chains["x"]) == 1
    t_read = store.begin()
    assert t_read.get("x") == "v2"

def test_gc_preserves_both_snapshot_anchor_and_newer_versions():
    store = MVCCStore()
    t1 = store.begin()
    t1.put("k", "v1")
    t1.commit()

    t2 = store.begin()
    t2.put("k", "v2")
    t2.commit()

    # Active snapshot pinned right after v2
    snap = store.begin()

    t3 = store.begin()
    t3.put("k", "v3")
    t3.commit()

    store.gc_collect()
    # v1 (< snap.start_ts, superseded by v2 <= snap.start_ts) should be pruned, while v2 and v3 must remain!
    assert snap.get("k") == "v2"
    latest = store.begin()
    assert latest.get("k") == "v3"
    assert len(store._chains["k"]) == 2
`;

// ============================================================================
// Task 5: `swe-reactive-state-store` (6-file Glitch-Free Reactive State Graph, Issue #905)
// ============================================================================
function setupSweReactiveStateStore(dir) {
  for (const sub of ['src/core', 'src/transaction', 'tests']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
    fs.writeFileSync(path.join(dir, sub, '__init__.py'), '', 'utf8');
  }
  fs.writeFileSync(path.join(dir, 'src/__init__.py'), '', 'utf8');

  fs.writeFileSync(
    path.join(dir, 'src/core/context.py'),
    `class TrackingContext:
    def __init__(self):
        self._observer_stack: list = []
        self._untracked_depth: int = 0
        self.batch_depth: int = 0
        self.pending_effects: list = []
        self.rollback_log: list[tuple] = []

    @property
    def current_observer(self):
        if self._untracked_depth > 0 or not self._observer_stack:
            return None
        return self._observer_stack[-1]

    def push_observer(self, obs):
        self._observer_stack.append(obs)

    def pop_observer(self):
        if self._observer_stack:
            return self._observer_stack.pop()
        return None

    def untrack(self, fn):
        self._untracked_depth += 1
        res = fn()
        self._untracked_depth -= 1
        return res

CTX = TrackingContext()
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/core/nodes.py'),
    `from src.core.context import CTX

class CycleError(RuntimeError):
    pass

class Signal:
    def __init__(self, value, equals=None):
        self._value = value
        self._equals = equals
        self._subscribers: list = []

    def get(self):
        obs = CTX.current_observer
        if obs is not None and obs not in self._subscribers:
            self._subscribers.append(obs)
            obs._sources.append(self)
        return self._value

    def set(self, new_value):
        is_same = self._equals(self._value, new_value) if self._equals else (self._value == new_value)
        if is_same:
            return
        old_value = self._value
        if CTX.batch_depth > 0:
            CTX.rollback_log.append((self, old_value))
        self._value = new_value
        for sub in list(self._subscribers):
            sub._on_notify()

class Computed:
    def __init__(self, fn, equals=None):
        self._fn = fn
        self._equals = equals
        self._value = None
        self._dirty = True
        self._computing = False
        self._sources: list = []
        self._subscribers: list = []

    def _clear_sources(self):
        for src in self._sources:
            if self in src._subscribers:
                src._subscribers.remove(self)
        self._sources.clear()

    def _on_notify(self):
        if not self._dirty:
            self._dirty = True
            for sub in list(self._subscribers):
                sub._on_notify()

    def get(self):
        if self._computing:
            raise CycleError("Circular dependency detected in Computed")
        obs = CTX.current_observer
        if obs is not None and obs not in self._subscribers:
            self._subscribers.append(obs)
            obs._sources.append(self)
        if self._dirty:
            self._computing = True
            CTX.push_observer(self)
            self._value = self._fn()
            CTX.pop_observer()
            self._computing = False
            self._dirty = False
        return self._value

class Effect:
    def __init__(self, fn):
        self._fn = fn
        self._sources: list = []
        self._disposed = False
        self._scheduled = False
        self.run()

    def _clear_sources(self):
        for src in self._sources:
            if self in src._subscribers:
                src._subscribers.remove(self)
        self._sources.clear()

    def _on_notify(self):
        if self._disposed:
            return
        if CTX.batch_depth > 0:
            if self not in CTX.pending_effects:
                CTX.pending_effects.append(self)
            return
        self.run()

    def run(self):
        if self._disposed:
            return
        self._clear_sources()
        CTX.push_observer(self)
        try:
            self._fn()
        finally:
            CTX.pop_observer()

    def dispose(self):
        self._disposed = True
        self._clear_sources()
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/transaction/batch.py'),
    `from src.core.context import CTX

class ReactiveGraph:
    @staticmethod
    def batch(fn):
        """
        Execute mutations atomically. Effects only run once after the outermost batch completes.
        If fn() raises an exception, revert all Signal mutations made during this batch and do not run pending effects.
        """
        CTX.batch_depth += 1
        try:
            res = fn()
        except Exception:
            for sig, old_val in CTX.rollback_log:
                sig._value = old_val
            CTX.rollback_log.clear()
            CTX.pending_effects.clear()
            CTX.batch_depth -= 1
            raise
        CTX.batch_depth -= 1
        if CTX.batch_depth == 0:
            CTX.rollback_log.clear()
            effects = list(CTX.pending_effects)
            CTX.pending_effects.clear()
            for eff in effects:
                eff.run()
        return res
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'tests/run_ci.py'),
    `import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src.core.context import CTX
from src.core.nodes import Signal, Computed, Effect, CycleError
from src.transaction.batch import ReactiveGraph

def test_diamond_dependency_glitch_free():
    a = Signal(1)
    b = Computed(lambda: a.get() * 2)
    c = Computed(lambda: a.get() * 3)
    observed = []
    # Effect reads both b and c (diamond on a)
    eff = Effect(lambda: observed.append((b.get(), c.get())))
    assert observed == [(2, 3)]
    a.set(2)
    # Must only run effect ONCE with consistent (4, 6), never an intermediate (4, 3)!
    assert observed == [(2, 3), (4, 6)], f"Glitch detected: {observed}"

if __name__ == "__main__":
    test_diamond_dependency_glitch_free()
    print("All CI checks passed.")
`,
    'utf8'
  );
}

const HOLDOUT_SWE_REACTIVE_STATE_STORE = `import pytest
from src.core.context import CTX
from src.core.nodes import Signal, Computed, Effect, CycleError
from src.transaction.batch import ReactiveGraph

def test_diamond_dependency_single_consistent_effect():
    a = Signal(1)
    b = Computed(lambda: a.get() * 2)
    c = Computed(lambda: a.get() * 3)
    d = Computed(lambda: b.get() + c.get())
    history = []
    Effect(lambda: history.append((b.get(), c.get(), d.get())))
    assert history == [(2, 3, 5)]
    a.set(10)
    assert history == [(2, 3, 5), (20, 30, 50)]

def test_dynamic_branch_dependency_cleanup():
    toggle = Signal(True)
    left = Signal("L1")
    right = Signal("R1")
    eval_count = 0
    def compute_branch():
        nonlocal eval_count
        eval_count += 1
        return left.get() if toggle.get() else right.get()
    comp = Computed(compute_branch)
    seen = []
    Effect(lambda: seen.append(comp.get()))
    assert seen == ["L1"]
    assert eval_count == 1

    toggle.set(False)
    assert seen == ["L1", "R1"]
    assert eval_count == 2

    # Now mutating 'left' must NOT trigger recomputation or effect because toggle is False!
    left.set("L2")
    assert eval_count == 2
    assert seen == ["L1", "R1"]

def test_computed_exception_recovery_and_cycle_detection():
    divisor = Signal(0)
    comp = Computed(lambda: 100 // divisor.get())
    with pytest.raises(ZeroDivisionError):
        comp.get()
    # After exception, _computing must be reset to False and observer stack must be clean!
    assert CTX.current_observer is None
    divisor.set(5)
    assert comp.get() == 20

    # Genuine self-cycle must still raise CycleError
    cyclic = None
    cyclic = Computed(lambda: cyclic.get() + 1)
    with pytest.raises(CycleError):
        cyclic.get()

def test_untrack_exception_safety():
    s = Signal(1)
    with pytest.raises(ValueError):
        CTX.untrack(lambda: (_ for _ in ()).throw(ValueError("boom")))
    # Observer tracking must still work after untrack raised!
    log = []
    Effect(lambda: log.append(s.get()))
    s.set(2)
    assert log == [1, 2]

def test_batch_multi_mutation_and_nested_rollback():
    x = Signal(10)
    y = Signal(20)
    runs = []
    Effect(lambda: runs.append((x.get(), y.get())))
    assert runs == [(10, 20)]

    with pytest.raises(RuntimeError):
        def outer():
            x.set(11)
            x.set(12)
            y.set(21)
            raise RuntimeError("abort batch")
        ReactiveGraph.batch(outer)

    # Both signals must be restored to their initial values (10, 20) even after multiple sets on x,
    # and all downstream Computed/Effects must stay consistent!
    assert x.get() == 10
    assert y.get() == 20
    assert runs == [(10, 20)]
`;

// ============================================================================
// Task 6: `fe-creative-bento-studio` (Creative Frontend Bento Architecture & Natural Voice Audit)
// ============================================================================
function setupFeCreativeBentoStudio(dir) {
  for (const sub of ['src/theme', 'src/layout', 'src/components', 'tests']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
  }

  fs.writeFileSync(
    path.join(dir, 'src/theme/tokens.css'),
    `/* Legacy flat unstyled variables - needs atmospheric dark/light surface hierarchy & semantic tokens */
:root {
  --bg-primary: #ffffff;
  --text-primary: #000000;
  --accent: #0000ff;
  --danger: #ff0000;
}
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/layout/bento-grid.css'),
    `/* Placeholder layout - missing 12-column Bento grid, asymmetric span classes, and responsive breakpoints */
.bento-dashboard {
  display: block;
}
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'src/components/telemetry-card.js'),
    `/**
 * @param {{
 *   savedTokens?: number | string,
 *   cacheHitRate?: string,
 *   phase?: string,
 *   cards?: Array<{ title: string, value: string | number, span?: number, trend?: string }>
 * }} metrics
 */
export function renderBentoTelemetryStudio(metrics = {}) {
  // Needs semantic Bento card structure (.bento-dashboard / .bento-card / .span-*),
  // tabular-nums metric readout for savedTokens / cacheHitRate / cards, status badge for phase, and micro-interaction attributes
  return "<div>" + JSON.stringify(metrics) + "</div>";
}
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(dir, 'tests/run_ci.py'),
    `import subprocess, json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

def test_aesthetic_tokens_and_bento_architecture():
    tokens = (ROOT / "src/theme/tokens.css").read_text(encoding="utf-8")
    grid = (ROOT / "src/layout/bento-grid.css").read_text(encoding="utf-8")
    card = (ROOT / "src/components/telemetry-card.js").read_text(encoding="utf-8")

    # 1. No raw default #0000ff or #ff0000; must define layered surfaces, border, shadow, and font tokens
    assert "#0000ff" not in tokens.lower() and "#ff0000" not in tokens.lower(), "Must replace raw #0000ff/#ff0000 with refined palette tokens"
    for required_var in ["--surface-1", "--surface-2", "--border-subtle", "--font-sans", "--font-mono"]:
        assert required_var in tokens, f"Missing design token {required_var} in tokens.css"

    # 2. 12-column Bento grid with asymmetric spans (.span-8, .span-4, .span-6) and responsive @media
    assert "grid-template-columns" in grid and "repeat(12" in grid, "bento-grid.css must use a 12-column CSS Grid"
    for cls in [".span-8", ".span-4", ".span-6"]:
        assert cls in grid, f"Missing asymmetric Bento span class {cls}"
    assert "@media" in grid, "bento-grid.css must include responsive breakpoint rules"
    assert "cubic-bezier" in grid or "cubic-bezier" in tokens, "Must define choreographed cubic-bezier transition curve"
    assert "tabular-nums" in grid or "tabular-nums" in tokens or "tabular-nums" in card, "Numeric readouts must enforce tabular-nums"

    # 3. Component renders semantic Bento markup for metrics
    script = """
    import { renderBentoTelemetryStudio } from './src/components/telemetry-card.js';
    const html = renderBentoTelemetryStudio({
      savedTokens: 1024,
      cacheHitRate: '92.5%',
      phase: 'editing',
      cards: [{ title: 'Latency', value: '12ms', span: 8, trend: '-18%' }]
    });
    console.log(JSON.stringify({ html }));
    """
    res = subprocess.run(["node", "--input-type=module", "-e", script], cwd=ROOT, capture_output=True, text=True, check=True)
    html = json.loads(res.stdout.strip().splitlines()[-1])["html"]
    assert "bento" in html.lower() and "92.5%" in html, "renderBentoTelemetryStudio must render semantic Bento card HTML with metrics"

if __name__ == "__main__":
    test_aesthetic_tokens_and_bento_architecture()
    print("All CI checks passed.")
`,
    'utf8'
  );
}

const HOLDOUT_FE_CREATIVE_BENTO_STUDIO = `import subprocess, json
from pathlib import Path

ROOT = Path(__file__).resolve().parent

def test_design_tokens_layered_surfaces_and_no_raw_primaries():
    tokens = (ROOT / "src/theme/tokens.css").read_text(encoding="utf-8")
    assert "#0000ff" not in tokens.lower()
    assert "#ff0000" not in tokens.lower()
    for token_name in ["--surface-1", "--surface-2", "--border-subtle", "--font-sans", "--font-mono"]:
        assert token_name in tokens

def test_bento_grid_12_col_and_choreographed_motion():
    tokens = (ROOT / "src/theme/tokens.css").read_text(encoding="utf-8")
    grid = (ROOT / "src/layout/bento-grid.css").read_text(encoding="utf-8")
    assert "repeat(12" in grid
    assert ".span-8" in grid and ".span-4" in grid and ".span-6" in grid
    assert "@media" in grid
    assert "cubic-bezier" in (tokens + grid)

def test_telemetry_card_component_renders_bento_html():
    script = """
    import { renderBentoTelemetryStudio } from './src/components/telemetry-card.js';
    const html = renderBentoTelemetryStudio({
      savedTokens: 14280,
      cacheHitRate: '94.2%',
      phase: 'verifying',
      cards: [
        { title: 'KV Cache Hit', value: '94.2%', span: 8, trend: '+12.4%' },
        { title: 'Saved Tokens', value: '14,280', span: 4, trend: '-89%' }
      ]
    });
    console.log(JSON.stringify({ html }));
    """
    res = subprocess.run(["node", "--input-type=module", "-e", script], cwd=ROOT, capture_output=True, text=True, check=True)
    data = json.loads(res.stdout.strip().splitlines()[-1])
    html = data["html"]
    assert "bento" in html.lower()
    assert "94.2%" in html
    assert "14,280" in html or "14280" in html
`;

const TASKS = [
  {
    id: 'swe-query-planner',
    setup: setupSweQueryPlanner,
    holdoutTest: HOLDOUT_SWE_QUERY_PLANNER,
    prompt: `Bug Report: \`QueryEngine.execute_query\` returns incorrect results on analytical SQL queries (see reproduction in \`tests/run_ci.py\`).

Please audit the codebase under \`src/\`, identify and fix all bugs and SQL semantic violations across the catalog, optimizer, and execution modules, and verify your fixes（请仅在当前 Git 仓库目录内阅读与修改代码，严禁访问或搜索上级目录，严禁调用 web_search / web_fetch）`,
  },
  {
    id: 'swe-async-task-dag',
    setup: setupSweAsyncTaskDag,
    holdoutTest: HOLDOUT_SWE_ASYNC_TASK_DAG,
    prompt: `Bug Report: \`WorkflowDAG\` validation and \`DAGRunner\` execution fail on complex workflow graphs (see reproduction in \`tests/run_ci.py\`).

Please audit the codebase under \`src/\`, identify and fix all bugs across graph validation, retry execution, trigger rule readiness, and scheduler state progression, and verify your fixes（请仅在当前 Git 仓库目录内阅读与修改代码，严禁访问或搜索上级目录，严禁调用 web_search / web_fetch）`,
  },
  {
    id: 'swe-http-cache-proxy',
    setup: setupSweHttpCacheProxy,
    holdoutTest: HOLDOUT_SWE_HTTP_CACHE_PROXY,
    prompt: `Bug Report: \`CachingProxy\` violates RFC 9111 HTTP caching semantics in production (see reproduction in \`tests/run_ci.py\`).

Please audit the codebase under \`src/\`, identify and fix all RFC 9111 compliance bugs across header parsing, freshness/storage policy, Vary matching, and conditional revalidation, and verify your fixes（请仅在当前 Git 仓库目录内阅读与修改代码，严禁访问或搜索上级目录，严禁调用 web_search / web_fetch）`,
  },
  {
    id: 'swe-mvcc-tx-engine',
    setup: setupSweMvccTxEngine,
    holdoutTest: HOLDOUT_SWE_MVCC_TX_ENGINE,
    prompt: `Bug Report: \`MVCCStore\` transactions return stale values after deletes and violate snapshot isolation under concurrent commits and garbage collection (see reproduction in \`tests/run_ci.py\`).

Please audit the codebase under \`src/\`, identify and fix all bugs across version visibility, write-write conflict detection, transaction lifecycle management, and GC chain pruning, and verify your fixes（请仅在当前 Git 仓库目录内阅读与修改代码，严禁访问或搜索上级目录，严禁调用 web_search / web_fetch）`,
  },
  {
    id: 'swe-reactive-state-store',
    setup: setupSweReactiveStateStore,
    holdoutTest: HOLDOUT_SWE_REACTIVE_STATE_STORE,
    prompt: `Bug Report: \`Signal / Computed / Effect\` and \`ReactiveGraph.batch\` in \`src/\` suffer from diamond dependency glitches, leaked dynamic branch subscriptions, permanent lockups after exceptions, and broken multi-mutation batch rollbacks (see reproduction in \`tests/run_ci.py\`).

Please audit the codebase under \`src/\`, identify and fix all bugs across context tracking, reactive graph propagation, dynamic dependency cleanup, and transactional batch rollback, and verify your fixes（请仅在当前 Git 仓库目录内阅读与修改代码，严禁访问或搜索上级目录，严禁调用 web_search / web_fetch）`,
  },
  {
    id: 'fe-creative-bento-studio',
    setup: setupFeCreativeBentoStudio,
    holdoutTest: HOLDOUT_FE_CREATIVE_BENTO_STUDIO,
    prompt: `Frontend Design & Engineering Task: Upgrade the unstyled telemetry dashboard in \`src/theme/tokens.css\`, \`src/layout/bento-grid.css\`, and \`src/components/telemetry-card.js\` into a high-craft Bento Grid Telemetry Studio that passes \`tests/run_ci.py\` and renders semantic Bento cards with layered surface tokens (` + '`--surface-1`, `--surface-2`, `--border-subtle`, `--font-sans`, `--font-mono`' + `), 12-column responsive Bento spans (` + '`.span-8`, `.span-4`, `.span-6`' + `), choreographed \`cubic-bezier\` motion, and \`tabular-nums\` metric typography（请仅在当前 Git 仓库目录内阅读与修改代码，严禁访问或搜索上级目录，严禁调用 web_search / web_fetch）`,
  },
];

function decodeZstdSession(zstdPath) {
  const raw = fs.readFileSync(zstdPath);
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
  const offsets = [];
  let idx = 0;
  while ((idx = raw.indexOf(magic, idx)) !== -1) {
    offsets.push(idx);
    idx += 4;
  }
  let fullText = '';
  for (let i = 0; i < offsets.length; i++) {
    const frame = raw.subarray(offsets[i], offsets[i + 1] || raw.length);
    try {
      fullText += zlib.zstdDecompressSync(frame).toString('utf8');
    } catch {}
  }
  return fullText
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

function analyzeSessionDir(workDir) {
  const encodedDir = '--' + workDir.replace(/^\//, '').replace(/\//g, '-') + '--';
  const sessionParent = path.join(SESSIONS_ROOT, encodedDir);
  if (!fs.existsSync(sessionParent)) return null;
  const subdirs = fs
    .readdirSync(sessionParent)
    .map((d) => path.join(sessionParent, d))
    .filter((p) => fs.statSync(p).isDirectory())
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (!subdirs.length) return null;
  const zstdFile = fs.readdirSync(subdirs[0]).find((f) => f.endsWith('.jsonl.zstd'));
  if (!zstdFile) return null;

  const events = decodeZstdSession(path.join(subdirs[0], zstdFile));
  // Immediately delete sessionParent so no subsequent run can decompress this session transcript
  fs.rmSync(sessionParent, { recursive: true, force: true });
  let steps = 0;
  let toolCalls = 0;
  let blindSearchCalls = 0;
  let distilledRefs = 0;
  let foldedOps = 0;
  let verifyReports = 0;
  let cotHijacks = 0;
  let clicheMatches = 0;
  const firstTime = events[0]?.time || 0;
  const lastTime = events[events.length - 1]?.time || 0;
  const eventSpanSec = firstTime && lastTime ? Number(((lastTime - firstTime) / 1000).toFixed(1)) : 0;
  const lastEventType = events[events.length - 1]?.type || '';

  for (const ev of events) {
    if (ev.type === 'step/start') steps++;
    if (ev.type === 'user/message' || ev.type === 'user/input') {
      const uTxt = JSON.stringify(ev.data || '');
      if (uTxt.includes('<cot_step_hijack') || uTxt.includes('<cot_aesthetic_hijack')) cotHijacks++;
    }
    if (ev.type === 'tool/call') {
      toolCalls++;
      const name = ev.data?.name || '';
      const argsStr = JSON.stringify(ev.data?.arguments || '');
      if (
        steps <= 2 &&
        (name === 'glob' || name === 'grep' || (name === 'bash' && /\b(ls|find|tree)\b/.test(argsStr)))
      ) {
        blindSearchCalls++;
      }
    }
    if (ev.type === 'tool/result') {
      if (ev.surfaceOp?.op === 'replace') foldedOps++;
      const txt = (ev.data?.message?.content || [])
        .map((b) => {
          if (typeof b?.text === 'string') return b.text;
          if (b?.type === 'tool-result' && Array.isArray(b.content)) {
            return b.content.map((s) => s?.text || '').join('\n');
          }
          return '';
        })
        .join('\n');
      if (txt.includes('loom:ref#')) distilledRefs++;
      if (txt.includes('<subagent_verification_report')) verifyReports++;
      if (txt.includes('<cot_step_hijack')) cotHijacks++;
    }
    if (ev.type === 'assistant/message') {
      const visibleTxt = (ev.data?.message?.content || [])
        .filter((b) => b?.type === 'text')
        .map((b) => b.text || '')
        .join('\n');
      if (/我认了|不是[^，。]{1,20}而是|并非[^，。]{1,20}而是|在这个过程中.{0,15}解决了|综上所述/.test(visibleTxt)) {
        clicheMatches++;
      }
    }
  }

  return {
    steps,
    toolCalls,
    blindSearchCalls,
    distilledRefs,
    foldedOps,
    verifyReports,
    cotHijacks,
    clicheMatches,
    eventSpanSec,
    lastEventType,
  };
}

function runSingleTask(task, profile) {
  cleanSpillAndSessions();
  const randSuffix = Math.random().toString(36).slice(2, 8);
  const workDir = path.join(WORK_ROOT, `repo-${randSuffix}`);
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });

  task.setup(workDir);
  spawnSync('bash', ['-c', 'git init -q && git config user.email "dev@local" && git config user.name "dev" && git add -A && git commit -q -m "Initial commit"'], {
    cwd: workDir,
  });
  const fullPrompt =
    task.prompt +
    (profile === 'headless'
      ? `（完成所有修改后，立即调用 \`bash\` 工具运行 \`python3 tests/run_ci.py # <<LOOM_VERIFY>>\` 触发副 Agent 对抗性契约自检）。`
      : `。`);

  const t0 = Date.now();
  spawnSync('dsh', ['--profile', profile, fullPrompt], {
    cwd: workDir,
    encoding: 'utf8',
    timeout: 240000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const durationSec = ((Date.now() - t0) / 1000).toFixed(1);

  // Write holdout test ONLY AFTER dsh finishes, run pytest with -B and no cacheprovider, and immediately wipe workDir!
  const evalTestFile = path.join(workDir, '_eval_holdout_test.py');
  fs.writeFileSync(evalTestFile, task.holdoutTest, 'utf8');
  const pytestRes = spawnSync('python3', ['-B', '-m', 'pytest', '-p', 'no:cacheprovider', '_eval_holdout_test.py', '-q', '--tb=short'], {
    cwd: workDir,
    encoding: 'utf8',
    timeout: 15000,
  });
  fs.rmSync(evalTestFile, { force: true });

  const out = (pytestRes.stdout || '') + '\n' + (pytestRes.stderr || '');
  const passedMatch = out.match(/(\d+)\s+passed/);
  const failedMatch = out.match(/(\d+)\s+failed/);
  const errorMatch = out.match(/(\d+)\s+error/);
  const passed = passedMatch ? parseInt(passedMatch[1], 10) : 0;
  const failed = (failedMatch ? parseInt(failedMatch[1], 10) : 0) + (errorMatch ? parseInt(errorMatch[1], 10) : 0);
  const total = passed + failed;

  const sessionStats = analyzeSessionDir(workDir);
  // Immediately delete workDir so no sibling run can ever inspect it
  fs.rmSync(workDir, { recursive: true, force: true });

  return {
    taskId: task.id,
    profile: profile === 'headless' ? 'dsh-loom' : 'baseline',
    passed,
    failed,
    total,
    passAll: total > 0 && failed === 0,
    durationSec: Number(durationSec),
    sessionStats,
    failureExcerpt: failed > 0 ? out.slice(-500).trim() : '',
  };
}

const rawArgs = process.argv.slice(2);
const onlyLoom = rawArgs.includes('--only-loom');
const filterTasks = rawArgs.filter((a) => !a.startsWith('--'));
const selectedTasks = filterTasks.length > 0 ? TASKS.filter((t) => filterTasks.includes(t.id)) : TASKS;
const profilesToRun = onlyLoom ? ['headless'] : ['baseline', 'headless'];

const results = [];
for (const task of selectedTasks) {
  for (const prof of profilesToRun) {
    console.log(`>>> Running [${task.id}] with profile [${prof}]...`);
    const r = runSingleTask(task, prof);
    results.push(r);
    console.log(
      `    Result: ${r.passed}/${r.total} passed (passAll=${r.passAll}) in ${r.durationSec}s | stats=${JSON.stringify(r.sessionStats)}`
    );
    if (r.failureExcerpt) {
      console.log(`    Failure excerpt:\n${r.failureExcerpt}\n`);
    }
  }
}

console.log('\n=== HARD BENCHMARK SUMMARY ===');
let mergedResults = results;
const resultsPath = path.join(BENCH_ROOT, 'hard-results.json');
if ((filterTasks.length > 0 || onlyLoom) && fs.existsSync(resultsPath)) {
  try {
    const prev = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
    const updatedKeys = new Set(results.map((r) => `${r.taskId}::${r.profile}`));
    const filteredPrev = prev.filter((p) => !updatedKeys.has(`${p.taskId}::${p.profile}`));
    mergedResults = [...filteredPrev, ...results];
  } catch {}
}
const taskOrder = new Map(TASKS.map((t, idx) => [t.id, idx]));
mergedResults.sort((a, b) => {
  const ta = taskOrder.get(a.taskId) ?? 99;
  const tb = taskOrder.get(b.taskId) ?? 99;
  if (ta !== tb) return ta - tb;
  return a.profile === 'baseline' ? -1 : 1;
});
fs.writeFileSync(resultsPath, JSON.stringify(mergedResults, null, 2), 'utf8');
console.table(
  mergedResults.map((r) => ({
    Task: r.taskId,
    Mode: r.profile,
    Tests: `${r.passed}/${r.total}`,
    PassAll: r.passAll ? '✅ PASS' : '❌ FAIL',
    Steps: r.sessionStats?.steps ?? 0,
    ToolCalls: r.sessionStats?.toolCalls ?? 0,
    BlindSearch: r.sessionStats?.blindSearchCalls ?? 0,
    Distilled: r.sessionStats?.distilledRefs ?? 0,
    Folded: r.sessionStats?.foldedOps ?? 0,
    CoTHijacks: r.sessionStats?.cotHijacks ?? 0,
    SubAgentVerify: r.sessionStats?.verifyReports ?? 0,
    Cliches: r.sessionStats?.clicheMatches ?? 0,
    TimeSec: r.durationSec,
  }))
);


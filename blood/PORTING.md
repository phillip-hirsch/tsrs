# Porting guide: TypeScript 7 (Go) to Blood

This folder holds the Blood version of tsrs. It is being written in stages next to the Rust code, which stays the
shipped version until the Blood version passes the same tests. `docs/PORTING.md` applies here too: the Go code at
the pinned commit is the specification, and a port keeps its names (in snake_case), structure, order and
diagnostics. This file covers what is different in Blood.

## Stages

[`PLAN.md`](PLAN.md) splits the stages into parts, one pull request each, and has the state of each part.

1. Scanner and parser, with the core and AST code they need. **Done.**
2. Binder, module resolution, checker. The Rust checker threads need stacks of 512 MB, which `std.sys.Thread` can give
   since Blood 0.0.23 (`stack_bytes`).
3. JavaScript and declaration output, command line, incremental builds.
4. Language server, API, lint.
5. Remove the Rust code, once the Blood version passes the same tests.

## Commands

`package.blood` pins Blood 0.0.23. Run these in `blood/`:

```sh
blood check --all-errors
blood lint
blood test
blood build --release --lto full -o ../target/tsrs-blood
```

`node tools/oracle/ast/blood.mjs` (from the repository root) is the acceptance test. It parses every conformance and
library file with the pinned Go parser and with this one, and fails if a tree, a diagnostic or a file field differs.
To fuzz, point `ORACLE_GO` and `ORACLE_RS` at the two binaries it builds in `target/blood-oracle/bin` and run
`node tools/fuzz/parser.mjs`. Rerun a finding a few times: Go picks spelling suggestions in random order, so it
can differ from itself.

`node tools/gen-ast/gen-blood.mjs` writes the generated files, which start with `Code generated`. Never edit those.
`tools/gen-check.sh` runs it too.

## Layout

One namespace per Go package, one file per Go file where the size allows it: `core`, `stringutil`, `jsnum`,
`tspath`, `diagnostics`, `ast`, `scanner`, `parser`. `oracle` is the program that prints trees for the comparison.

## Tree

- `ast.Ast` holds the trees of the files one parser read. Nodes and lists are runs of words in the flat vector
  `Ast.words`, and `NodeId`, `ListId` and `Nodes` are indexes into it (`Texts` into `Ast.texts`). Index 0 is Go's nil.
  Go's `*Node` that can be nil is `Option<NodeId>`.
- A node is a header of four words (kind and length, flags, position, parent) with its `u32` slots right after it. `Ast.end`
  adds the length to the position; a node whose length does not fit in its bits has its end in `Ast.lists`. The generator
  decides the slot order and writes one accessor per field: `a.binary_expression_left(n)`.
- A list has a header of four words too (count and list bits, position, end, parent) with its nodes right after it, and
  after them the modifier flags if it is a modifier list. The stored parent of a node in a list is the list, and the
  stored parent of the list is the node that has it. Read it with `Ast.parent`, which skips the list.
- `ast.SourceFile` is the tree plus `FileInfo`, the fields of Go's `SourceFile`. Its slices (imports, diagnostics, pragmas)
  are runs in `Ast.lists`, because most files have none.
- JSDoc of a TypeScript file is parsed when `Parser.jsdoc_of` first asks for it, except that a comment with `@see`
  or a `@link` tag is parsed with the file, as in Go. The parser copies a file when `jsdoc_of` turns to it from another one,
  so ask file by file.
- A text is raw bytes, as in Go. `core.Text` points into the source, or into a pool when the scanner computed it.
  A lone surrogate is kept as its three-byte form.
- An `Ast` holds at most 2 GB of source, 2 GB of computed text and 2^32 words of nodes and lists (16 GB). At a limit an
  `assert` stops the program: a `Text` or a `NodeId` past it would name something else. Memory comes back only when the
  `Ast` is dropped, so a program that parses new versions of its files must start a new parser from time to time.

## Where the shape differs from Go

- Go's scanner calls the parser back on an error. Here it queues errors, and the parser calls `report_scan_errors`
  after each scan, which keeps Go's order.
- The parser passes itself as `mut` to function values, as Go does. Blood 0.0.23 rejects that for a struct with a `[u8]`
  field, whose bytes the function could write. It also rejects a read-only `view [u8]` field, which is a bug
  (anomalyco/blood issue 244). So the scanner owns its copy of the source.
- Go makes a node and then calls `finishNode`. For the most frequent kinds the parser calls `new_finished_x` instead, which
  takes the range and the flags too. `FINISHED` in the generator lists these kinds. Those for tokens, identifiers and
  literals are written by hand in `ast.blood`.
- A new node or list becomes the parent of its children at once. In Go `finishNode` sets the parents, and a node or list that
  the factory makes around nodes of a finished tree leaves their parents alone. The parsed trees end up with the same parents.
  The transformers of stage 3 reuse nodes of the source tree, so they need constructors without this.
- Where Go tests the token with a `switch` or a chain of calls on a hot path, the parser may first look it up in a table by kind
  (`ast.kind_table`). Such a table holds only tokens for which Go's answer needs no context and no look-ahead. The port of Go's
  function answers for the others. Blood takes no constant as the length of an array, so after an update adds a kind, replace
  the number in the types of these tables by hand. The compiler shows each place.
- The stack of a thread does not grow as Go's does. So on the way through nested code, the parser keeps rare branches and saved
  states out of the frames that nest: in functions marked `@inline(never)`, or in a vector such as `arrow_tries`.
- A view of one field can't be passed to a method of the whole parser. It can be passed to a method of another field:
  `take_nodes` passes a view of `p.node_stack` to `p.ast`.
- Parameters can't be reassigned, so a function that changes one starts with `let pos = pos;`. `blood-lint.json`
  allows `shadowed_param` for this. It allows `bool_param_flag` because Go's signatures have such parameters, and
  `large_copy_struct` because the parser saves its state by copying it.

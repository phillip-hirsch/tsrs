# Porting guide: TypeScript 7 (Go) to Blood

This folder holds the Blood version of tsrs. It is being written in stages next to the Rust code, which stays the
shipped version until the Blood version passes the same tests. `docs/PORTING.md` applies here too: the Go code at
the pinned commit is the specification, and a port keeps its names (in snake_case), structure, order and
diagnostics. This file covers what is different in Blood.

## Stages

[`PLAN.md`](PLAN.md) splits the stages into parts, one pull request each, and has the state of each part.

1. Scanner and parser, with the core and AST code they need. **Done.**
2. Binder (**done**), module resolution, checker.
3. JavaScript and declaration output, command line, incremental builds.
4. Language server, API, lint.
5. Remove the Rust code, once the Blood version passes the same tests.

## Commands

`package.blood` pins Blood 0.0.28. Run these in `blood/`:

```sh
blood check --all-errors
blood lint
blood test
blood build --release --lto full -o ../target/tsrs-blood
```

The acceptance tests run every conformance and library file through the pinned Go code and through this one. Run them from the
repository root:

- `node tools/oracle/ast/blood.mjs` compares the trees, diagnostics and file fields of the parser.
- `node tools/oracle/binder/blood.mjs` compares the symbols, tables, flow nodes and diagnostics of the binder, the JSDoc that a
  checker asks for, and the answers of the name and reference resolvers. It uses one thread, and then four that read each other's files.
  Each identifier is resolved inside its own file. So no comparison reaches what the resolvers do across files: the error for an enum member of
  another file under `isolatedModules` (TS1281), the export of a UMD module of another file, and the hooks that only a checker fills in, such as
  `get_element_access_expression_name`, the one for merged symbols and the cache for scope changes. Compare those with the checker.

To fuzz, point `ORACLE_GO` and `ORACLE_RS` at the two binaries that a script builds in `target/blood-oracle/bin` and run
`node tools/fuzz/parser.mjs`. Rerun a finding a few times: Go picks spelling suggestions in random order, so it
can differ from itself.

`node tools/gen-ast/gen-blood.mjs` writes the generated files, which start with `Code generated`. Never edit those.
`tools/gen-check.sh` runs it too.

## Layout

One namespace per Go package, one file per Go file where the size allows it: `core`, `stringutil`, `jsnum`,
`tspath`, `diagnostics`, `ast`, `scanner`, `parser`, `binder`. The programs `oracle` and `binder_oracle` print what the
comparisons need. `binder_oracle` also measures: it takes a mode (`parse`, `both`, `bind`, `load`, `resolve`, `visit`, `climb` or `containers`),
rounds and threads, and `crates/tsrs_binder/examples/binder_oracle.rs` does the same work in Rust.

## Tree

- `ast.Ast` holds the trees of the files one parser read. Nodes, lists, symbols and flow nodes are runs of words in one flat
  vector, and `NodeId`, `ListId` and the others are indexes into it plus the base of the `Ast` ("Threads and checkers"). Index 0 is
  Go's nil. Go's `*Node` that can be nil is `Option<NodeId>`.
- A node is a header of four words (kind and length, flags, position, parent) with its `u32` slots right after it, and then the
  fields that the binder writes. `Ast.end` adds the length to the position; a node whose length does not fit in its bits has its end
  in `Ast.lists`. The generator decides the slot order and writes one accessor per field: `a.binary_expression_left(n)`.
- A list has a header of three words (count and list bits, position, end) with its nodes right after it, and after them the
  modifier flags if it is a modifier list. It has no parent: a node in a list stores the node that has the list.
- Functions that only read a tree are methods of `Ast<S>` with `S: TreeStore`, so the parser, the binder and the checker share
  them. `Ast` alone is an `Ast<Trees>`, the only one that can be changed.
- `ast.SourceFile` is the tree plus `FileInfo`, the fields of Go's `SourceFile`. Its slices (imports, diagnostics, pragmas)
  are runs in `Ast.lists`, because most files have none.
- JSDoc of a TypeScript file is parsed when `Parser.jsdoc_of` first asks for it, except that a comment with `@see`
  or a `@link` tag is parsed with the file, as in Go. Ask file by file, because turning
  to another file takes some work. A checker asks `Parser.jsdoc_of_shared` instead ("Threads and checkers").
- A text is raw bytes, as in Go. `core.Text` points into the source, or into a pool when the scanner computed it.
  A lone surrogate is kept as its three-byte form.
- An `Ast` holds at most 2 GB of source, 2 GB of computed text and the words of its id range, which is at most 2^32 words (16 GB) for the whole program. At a limit an
  `assert` stops the program: a `Text` or a `NodeId` past it would name something else. Memory comes back only when the
  `Ast` is dropped, so a program that parses new versions of its files must start a new parser from time to time.

## Where the shape differs from Go

- Go's scanner calls the parser back on an error. Here it queues errors, and the parser calls `report_scan_errors`
  after each scan, which keeps Go's order.
- The parser passes itself as `mut` to function values, as Go does. Blood 0.0.28 rejects that for a struct with a `[u8]`
  field, whose bytes the function could write. It also rejects a read-only `view [u8]` field, which is a bug
  (anomalyco/blood issue 244). So the scanner has no text: each of its functions that reads one gets it as the argument `src`.
  The parser passes `p.ast.padded_source(p.file_text)`, the text in the tree and `core.PADDING` after it. A text is in memory once.
- The scanner builds a computed value (a string with escapes, a number) at the end of its pool. When a statement starts and the pool
  has more than 64 kB, the parser empties it, because the tree has its own copy. It must not do so while a saved scanner state may come back:
  code that saves a state and then parses something that can have a statement in it adds 1 to `held_states` until it is done.
- Go makes a node and then calls `finishNode`. For the most frequent kinds the parser calls `new_finished_x` instead, which
  takes the range and the flags too. `FINISHED` in the generator lists these kinds. Those for tokens, identifiers and
  literals are written by hand in `ast.blood`.
- A new node becomes the parent of its children at once, also of those in its lists. In Go `finishNode` sets the parents, and a node
  that the factory makes around nodes of a finished tree leaves their parents alone. The parsed trees end up with the same parents. There is
  one exception: in a JavaScript file, Go leaves the name of a decorator that follows `/** @overload */` without a parent, and code that goes up from
  it crashes. Here it has its parent.
  The node builder of the checker and the transformers of stage 3 reuse nodes of the source tree, so they call
  `own.set_adopts(false)` on the `Ast` they build in.
- Where Go tests the token with a `switch` or a chain of calls on a hot path, the parser may first look it up in a table by kind
  (`ast.kind_table`). Such a table holds only tokens for which Go's answer needs no context and no look-ahead. The port of Go's
  function answers for the others. These tables have 512 entries, one for each value of the 9 bits that hold a kind, so a new
  kind needs no change there.
- Go's `lookAhead` saves the scanner, scans and goes back. Before that, the parser asks for a glance (`p.glance`, `p.glance_at`, `p.next_is`): the kind and the
  end of the next token, read from its bytes while the scanner stays where it is. It knows only ASCII names, keywords, `=>` and tokens of one byte, after
  at most one space. For all others it answers `.Unknown`, and then the look ahead of Go decides. `check_glances` in the tests compares both.
- Code that looks past a line break must know that the scanner skips the whole line of a merge conflict marker. `next_visible_byte` does.
- After a JSX fragment without a closing tag, the token of the parser and the one of the scanner differ, in Go too. Each `rewind` of Go makes them the same again. So code
  that answers in place of a look ahead or a `mark` and `rewind` calls `take_over_token` where Go rewinds, even if it only compares `p.token`.
- Go walks long chains of nodes again and again: `a?.b?.c` of length n took n² steps in `containsNarrowableReference` and
  `isNarrowableReference`. The binder marks the links it has already decided (`chain_mark`, `reference_mark`). The answers are Go's.
- Go's `slices.SortFunc` is not stable, but where it puts equal elements is always the same and can show in the output. `core.sort_func` is a port of it.
  Use it for `SortFunc`. `Vec.sort_by` is stable: use it for `SortStableFunc`.
- The stack of a thread does not grow as Go's does. So on the way through nested code, the parser keeps rare branches and saved
  states out of the frames that nest: in functions marked `@inline(never)`, or in a vector such as `arrow_tries`.
- A view of one field can't be passed to a method of the whole parser that writes the field. It can be passed to a method of another field:
  `take_nodes` passes a view of `p.node_stack` to `p.ast`.
- Parameters can't be reassigned, so a function that changes one starts with `let pos = pos;`. `blood-lint.json`
  allows `shadowed_param` for this. It allows `bool_param_flag` because Go's signatures have such parameters, and
  `large_copy_struct` because the parser saves its state by copying it.

## Symbols and flow nodes

- A `SymbolId` names eight words in the `Ast` that made the symbol. The fields that few symbols have (members, exports, export symbol) are in
  three more words that a symbol gets when it needs them. A flow node takes three words.
- A `TableId` names a symbol table: entries of hash and symbol in the order of insertion, and an index by hash when it has
  room for more than eight. Iteration follows insertion, as Go's `SymbolTable` of the pinned commit does.
- A `NameId` names two words with the place of a text. The names that Go starts with `\xFE` are in the first words of every `Ast` with the
  same ids, so `ast.NameId.DEFAULT` can be compared as a number. Two other ids may name the same text: compare them with `same_text`,
  or look up `Ast.name_at(id)`, which has the hash. An identifier keeps the hash of its text, so `identifier_name(n)` is only a read.
- If a table has a symbol under another name than its own, a small symbol with `SymbolFlags.NameProxy` stands in the entry. The functions
  of `symbol.blood` hide it.

## Threads and checkers

### Decision

All nodes, symbols, flow nodes and texts of a program are named by one kind of absolute 32-bit id. One `Ast` is the unit that one thread
fills and that all threads read later.

1. `IdSpace.take(words)` gives each `Ast` an aligned range of ids whose size is a power of two. A range costs no memory. All ranges of a
   program share 2^32 ids. The range of an `Ast` cannot grow later. `binder_oracle.main` gives each parser thread 2^28 ids and each reader 2^22.
   No range has the first 2^20 ids, because id 0 and the internal names mean the same in every `Ast`.
2. A parser thread parses into its `Ast` and then binds it with one `Binder`. No other thread sees it meanwhile.
3. `Forest.new(trees)` takes all of them. From then on nobody can change them: `Forest` has no function that does, and a thread gets it through
   `std.sync.Shared`, which only lends it for reading. There is no lock and no copy.
4. Each checker thread calls `forest.open()` once. The `ForestReader` has a table with the words of each block of 2^20 ids, so a read is one
   look at the table and one at the words.
5. A checker has its own `Ast` for the nodes, symbols and names that it makes. `own.with_forest(reader)` reads both: an id tells where it
   belongs. So a new node can have a child from a file, and a merged symbol can point to declarations of several files.

The rules that follow for the checker:

- `Checker` is one struct and its functions are methods with `mut c: Checker`. The program is a second parameter, `p: ForestReader`, and not a
  field, because Blood does not let a function change `c` while it reads through a view in `c`. `c.at(p)` makes the reader for one expression.
- A callback that needs the checker gets it as an argument: `{ mut c, node => ... }`. Collect the children of a node first if the callback changes
  `c`, as `checker_tests.blood` does. That test is a small checker with all of this in it.
- A checker changes only its own `Ast`, so it copies a symbol or a table of a file before it changes it, as Go's `cloneSymbol` does. `table_set_shared`
  puts a symbol of any `Ast` into a table of the checker. `table_set` and `table_get_or_reserve` read names in one `Ast` only: they are for the binder.
- Go up with `climb` when only the kind decides where to stop, and otherwise with `find_ancestor`, whose callback gets the kind. Both look at
  the table of blocks once and not at each step. `get_source_file_of_node` does not go up at all for a node of a parsed file: an `Ast` keeps where the nodes of
  each file end (`Ast.end_part`). It goes up for nodes that a checker made and while the file is still being parsed.
- `new_modifier_list` and `modifiers_to_flags` read the kinds of the nodes. For nodes of a file, get the flags from the reader of both and make
  the list with `new_modifier_list_of`.
- What a checker knows about a node or symbol is in a `core.LinkStore<V>`, found by the id. `core.IdMap` holds one number per id. A map takes
  36 kB when it is empty, and 16 kB more for each range of 2^20 ids in which it has an entry, wherever that range is.
  Types belong to one checker, as in Go, so put them in vectors of the checker and name them by index. Do not use a `FlowId` as a key: the
  map keeps ids apart that differ by 4 or more, and a flow node has three words.
- `Parser.jsdoc_of_shared` parses the JSDoc of a node into the checker's own `Ast` the first time the checker asks. Each checker that asks parses it
  again. The range of the checker needs room for those comments, and its `Ast` keeps a copy of the text of each such file.
- The resolvers are generic functions over a trait. A method of the trait is a hook of Go's struct, and one that Go may leave nil has a
  default.
- `Ast.subtree_facts` and the deep clone work on an `Ast` that can be changed. A checker that clones a node of a file needs a variant that reads
  `Ast<Both>` and writes `own`. It is not written yet.

### Numbers

Measured on an Apple M3 Pro with Blood 0.0.28 against the Rust parser and binder in this repository, both as release builds. "Tests" are the 18,285
conformance test files (7.9 MB) and "libraries" the 116 library files (3.9 MB). The PGO builds are trained on one half of the files and measured on the
other half. Each cell is Rust, then Blood. The programs took turns, and the numbers are the median of whole runs and the least of repeated rounds.

What a user gets (`load`: read, parse and bind once, the whole process):

| Build, threads | Files | Time in ms | Instructions in millions | Peak memory in MB |
| --- | --- | --- | --- | --- |
| Plain, 1 | tests | 459 / 407 | 5,747 / 5,470 | 132.5 / 109.1 |
| Plain, 1 | libraries | 16.5 / 13.1 | 201 / 170 | 16.9 / 14.9 |
| Plain, 4 | tests | 150 / 141 | 5,760 / 5,484 | 135.6 / 110.1 |
| Plain, 4 | libraries | 10.8 / 8.9 | 202 / 172 | 17.9 / 15.6 |
| PGO, 1 | tests, half | 198 / 180 | 2,373 / 2,301 | 62.3 / 51.2 |
| PGO, 1 | libraries, half | 10.4 / 9.1 | 117 / 107 | 12.5 / 10.9 |
| PGO, 4 | tests, half | 68.7 / 65.0 | 2,380 / 2,307 | 63.5 / 51.8 |
| PGO, 4 | libraries, half | 9.0 / 7.7 | 119 / 109 | 13.4 / 11.5 |

The operating system opens and reads the files in most of that time. Without it, in ms:

| Build, threads | Files | Parse | Parse and bind | Bind |
| --- | --- | --- | --- | --- |
| Plain, 1 | tests | 64.3 / 37.4 | 103.4 / 63.4 | 36.3 / 25.4 |
| Plain, 1 | libraries | 5.98 / 3.98 | 9.94 / 6.25 | 3.73 / 2.38 |
| Plain, 4 | tests | 17.6 / 10.0 | 28.2 / 17.8 | 10.2 / 7.24 |
| Plain, 4 | libraries | 3.51 / 2.36 | 5.70 / 3.76 | 2.23 / 1.40 |
| PGO, 1 | tests, half | 26.0 / 16.5 | 41.6 / 26.9 | 13.8 / 10.2 |
| PGO, 1 | libraries, half | 3.15 / 2.16 | 5.20 / 3.57 | 1.75 / 1.25 |
| PGO, 4 | tests, half | 7.17 / 4.46 | 11.5 / 7.71 | 4.13 / 3.13 |
| PGO, 4 | libraries, half | 2.70 / 1.98 | 4.34 / 3.14 | 1.52 / 1.12 |

Reads of shared trees as a checker does them, in ms, on all files with the plain build and on the half with PGO:

| Mode | Files | Plain, 1 thread | Plain, 4 threads | PGO, 1 thread | PGO, 4 threads |
| --- | --- | --- | --- | --- | --- |
| `visit`: all nodes | tests | 8.37 / 8.03 | 3.64 / 2.78 | 3.93 / 3.71 | 1.69 / 1.28 |
| | libraries | 0.70 / 0.64 | 0.44 / 0.41 | 0.49 / 0.44 | 0.42 / 0.37 |
| `resolve`: the name of each identifier | tests | 31.5 / 27.6 | 9.57 / 8.02 | 13.0 / 12.6 | 4.04 / 3.65 |
| | libraries | 3.50 / 2.74 | 2.16 / 1.61 | 1.94 / 1.65 | 1.63 / 1.37 |
| `climb`: all ancestors of each identifier | tests | 10.7 / **13.6** | 4.38 / 4.11 | 5.53 / **6.36** | 2.08 / 1.95 |
| | libraries | 0.88 / **1.17** | 0.56 / **0.71** | 0.68 / **0.79** | 0.58 / **0.68** |
| `containers`: its file, class, `this` container and root declaration | tests | 15.3 / **20.0** | 5.37 / **5.81** | 8.30 / **9.71** | 2.73 / **2.83** |
| | libraries | 1.21 / **1.78** | 0.75 / **1.08** | 1.00 / **1.33** | 0.87 / **1.14** |

The bold numbers are the ones where Rust is faster. One step to the parent takes Blood 1.8 ns and Rust 0.8 ns. Rust follows a pointer. Here the id of the
parent first has to become an address, with a subtraction and an addition between two loads, and each load waits for the one before. The loop has no other
work left: other forms of it, with one check for all words, with the parent in the first word, or with a 64-bit subtraction, took the same time. The Rust checker on
the `src` folder of VS Code (12,032 files) spends 3% of its samples in all functions that go up from a node, and 2% in the name resolver.
`resolve` takes up to 1.2 times the instructions of Rust, in fewer cycles on the tests.

The user accepted the slower walks up (`climb` and `containers`) for now, on 2026-12-30. Part 2d must measure them again in the real checker. If they cost too much
there, two ways are left to try: a table per file with the container of each node, which takes memory and code, or raw pointers from `std.Unsafe`, which have no safety checks.

85 more inputs have one kind of code each, such as decorators, long strings, deep nesting or JavaScript assignments. With the plain build Blood is faster on
all of them that take longer than 0.01 ms, in parsing, in binding and in both together, with one thread and with four. `load` needs less memory on all of them with one thread.
With four threads it needs more on a file of zero bytes (2.16 against 2.08 MB), on one of one byte (2.18 against 2.08 MB) and on nested calls (3.61 against 3.59 MB).

With PGO on one thread, parsing is faster on all of them, and so are both steps together. Binding alone is slower on a few, by at most 0.05 ms. In six runs it took 1.06 to 1.11 times as long
as in Rust on the conformance file `binderBinaryExpressionStressJs`, 1.04 to 1.07 times on many regular expressions, up to 1.10 times on nested arrow functions and up to 1.08 times on
nested calls. Duplicate declarations were within 6%, with 1.41 times the instructions.

The parser answers most look aheads of Go from the bytes of the next tokens: 41,000 are left of 174,000 on the tests, and 1,900 of 25,500 on the libraries. It takes
fewer instructions than the Rust parser on the libraries and the tests. In repeated rounds with PGO it takes 1.12 times as many on the libraries (in 0.69 of the time), because each round clears
the memory of the last one. A whole process with one round takes 0.92 times as many.

### Measured and rejected

- Ids relative to a file with a file number beside them: two words per reference, or a search for the file at each read.
- 64-bit ids: every slot and every stored reference doubles.
- Moving the ids of each `Ast` in a pass after parsing, or copying all trees into one vector: another pass over all words, and twice the memory for a moment.
- One sparse vector of 16 GB that all parsers fill: it reads fastest, but Blood has no safe way to write to parts of it from several threads.
- A search over the ranges for each read instead of the table of blocks: 17 instructions instead of 9.
- A list as the stored parent of its nodes: each step up needed a second read and a test. `climb` took 24 ms instead of 10.
- Generated copies of the utilities for shared trees, or a trait with a default method per accessor: more code and not faster than `Ast<S>`.
- One table of pages for all ids of a map of links: 0.15 to 0.2 ns less per read, but it reached up to the highest id. A checker behind four parser
  threads paid 21 MB and 2 ms for each map.
- Links in a plain table of pages (28.5 bytes per link), a hash map (18 bytes, 3.7 ns per read) or a number in every node (4 bytes per node
  for each checker, and it needs memory that checkers can write).
- A `view` of the program inside `Checker`, or a `Shared` handle in it: Blood refuses the first, and the second needs a closure at every read.
- Clearing the words of an `Ast` in steps of 32 kB as nodes need them, instead of asking for zero pages: up to 30% fewer instructions in repeated rounds, but 9% more time,
  also in a process with one round.
- Searching for the end of a comment in blocks of 64 bytes instead of 16: 2% fewer instructions on the libraries and no less time.

## Files and threads, for the module loader

- A thread entry can use only services that threads may share, such as `std.sys.Fs` and `std.sys.Threads`. Write `needs { std.sys.Fs }` on the entry function
  and on the function that starts the thread. `provide` works only in `main` and in tests.
- Start a thread with `std.sys.Thread.spawn(job, .{ stack_bytes: .Some(512 << 20) }, entry)`. The stack takes memory only where the thread touches it.
  Its argument and result must be `std.Portable`. `binder_oracle.main` has the whole pattern, with `std.sync.Shared` and a counter for the next file.
- Read each file on the thread that parses it, as `read_source` in `binder_oracle.main` does: open it, ask the open file for its size, read onto the
  end of the vector that `Ast.take_source` gives, put it back with `Ast.put_source`, and call `parse_added_source_file`. So no text is copied.
  Asking for the size by path walks the path once more, which costs about 15,000 instructions per file.
- Call `Ast.reserve` once per thread before the first file, for more source than you expect (`UNKNOWN_SOURCE` is 16 MB, which reserves 512 MB of addresses).
  Memory that is never touched costs neither time nor memory. An `Ast` that has to grow copies its words and has both copies in memory for a moment.

## Speed

- Compare with `blood build binder_oracle.main --release --lto full` and `cargo build --release --example binder_oracle -p tsrs_binder`.
- For PGO build with `--pgo generate=DIR`, run it, merge with `xcrun llvm-profdata merge`, and build with `--pgo use=FILE`. Blood 0.0.28 writes the
  format of Apple's `llvm-profdata`; the Rust toolchain needs that of LLVM 23.
- A small function that is called for each node pays for its frame and its checks. What helped: `@inline(always)` on accessors, `@cold` on the rare
  branch, one slice for several words of a node, and `@overflow(wrap)` where a bounds check follows anyway.
- A `match` on the kind before other branches helps the processor to predict those. The generated `for_each_child` has one arm for the kinds with the
  same children, and a walk over a shared tree takes 35% less time with it than with a loop over a table of slots.
- A program that parses many times in one process gets used memory back from the allocator, which then has to clear all that `Ast.reserve` asks for. The repeated rounds
  of `binder_oracle` pay for that and a normal run does not, so compare whole runs with one round too. A language server that parses one file again must
  reserve for that file only.
- `load` with one round is what a user gets: each thread reads its files into its tree. All other modes read the files first and keep them,
  so the text is in memory twice.

## Limits of Blood 0.0.28

- A method that takes `mut p` can get a view of a field of `p` only if it never writes that field. Else use a loop over indexes.
- A function with `@inline` can call its callback in one place only, and `@overflow(wrap)` on it must match the caller. `for_each_child` is
  therefore no `@inline` function.
- The length of an array must be written as a number.
- A struct with a `[u8]` or `view [u8]` field can't be passed on as `mut` ("Where the shape differs from Go").

# Porting guide: TypeScript 7 (Go) to Blood

This folder holds the Blood version of tsrs. It is being written in stages next to the Rust code, which stays the
shipped version until the Blood version passes the same tests. `docs/PORTING.md` applies here too: the Go code at
the pinned commit is the specification, and a port keeps its names (in snake_case), structure, order and
diagnostics. This file covers what is different in Blood.

## Stages

[`PLAN.md`](PLAN.md) splits the stages into parts, one pull request each, and has the state of each part.

1. Scanner and parser, with the core and AST code they need. **Done.**
2. Binder, module resolution, config and command line parsing, loading a program, printer (**done**), checker.
3. JavaScript and declaration output, command line, incremental builds.
4. Language server, API, lint.
5. Remove the Rust code, once the Blood version passes the same tests.

## Commands

`package.blood` pins Blood 0.0.30. If a newer default refuses this pin, put `BLOOD_TOOLCHAIN=0.0.30` in front of each command. To build for arm64, except for Windows, Blood needs clang 18 or newer, or Apple's clang 17 or newer. Run these in `blood/`:

```sh
blood check --all-errors
blood lint
blood test
blood build oracle.binder.main --release --lto full -o ../target/tsrs-blood-binder
```

`blood lint` must have no findings, and CI also fails on advice, for which `blood lint` alone exits with 0.

The acceptance tests run every conformance and library file through the pinned Go code and through this one. Run them from the
repository root:

- `node tools/oracle/ast/blood.mjs` compares the trees, diagnostics and file fields of the parser.
- `node tools/oracle/binder/blood.mjs` compares the symbols, tables, flow nodes and diagnostics of the binder, the JSDoc that a
  checker asks for, and the answers of the name and reference resolvers. It uses one thread, and then four that read each other's files.
  Each identifier is resolved inside its own file. So no comparison reaches what the resolvers do across files: the error for an enum member of
  another file under `isolatedModules` (TS1281), the export of a UMD module of another file, and the hooks that only a checker fills in, such as
  `get_element_access_expression_name`, the one for merged symbols and the cache for scope changes. Compare those with the checker.

- `node tools/oracle/module/blood.mjs` compares module resolution, with its traces: the imports of every test of the test suite (2,319 scenarios), 3,000 random package trees in memory, 1,000 more
  whose files change in between, and 150 of each kind on the disk with links, odd names and files that can't be read. Each set runs without caches and then with one set of caches on one
  and on four threads. `--seed N` gives other random trees. `--project DIR` compares the names that the files in an installed `node_modules` import.
  The Go program stops itself above 2 GB: a package whose `imports` lead back to themselves with a longer name made it take 136 GB once.
- `node tools/oracle/leaf/blood.mjs` compares the functions below it on random input: paths, versions and ranges, globs, `package.json`, dynamic file names and
  content mapper filters.

- `node tools/oracle/tsoptions/blood.mjs` compares how configs and command lines are read: options, file lists and their order, wildcard directories, output paths, `--showConfig` and
  each diagnostic with its place. It takes all 4,549 configs and command lines of the test suite and of Go's unit tests, and random ones that are often wrong. Then all configs
  are read again with one cache for those that others extend, on one and on four threads. `--seed N` gives other random ones. `--project DIR` compares the configs of a project.
- `node tools/oracle/printer/blood.mjs` prints every conformance and library file and 6,000 random ones in 22 ways and compares the text and the source map byte by byte. The ways are in `tools/oracle/printer/main.go` and
  `cases.go`: the options of the printer, copies without positions, trees that a visitor changed at random, nodes that the factory and its helpers make, generated names, each node alone, the writer of the change tracker, and source maps through a
  span map. The random files are changed test files (comments, line breaks and escapes in odd places, broken code), literals, expressions with parentheses in odd places, and very long and very deep ones.
  `--mode NAME` runs one way, `--list FILE` other files, `--seed N` and `--count N` choose the random ones. Go panics on some files; the count is in the output. Then the ways are compared one by one.
- `node tools/oracle/modulespecifiers/blood.mjs` compares the names that files get in an import: 42 handcrafted projects, 6,000 random ones with about 15 questions each (`paths`, `exports`, `imports`, `typesVersions`, links, `rootDirs`,
  referenced projects, all endings and preferences), and 3,000 random regular expressions that exclude names, on 56 texts each. `--seed N` and `--count N` choose the random ones, `--files FILE` runs the scenarios in a file. Go looks through the
  links in the order of a map, so where Blood differs in a project with links Go runs 200 times, and one of its answers has to match. Questions that Go panics on are left out and counted.
- `node tools/oracle/astnav/blood.mjs` asks every function of `astnav` at every position of the conformance and library files and of 4,000 random ones (at samples of the positions in long files), also in broken code and JSDoc. Then it asks all but the library files once more, with nodes
  that have lost their position, as a transformer makes them.
  `node tools/oracle/pseudochecker/blood.mjs` asks every function of `pseudochecker` about each node that the checker may pass it. Both take `--list FILE`, `--seed N` and `--count N`.
- `node tools/oracle/sourcemap/blood.mjs` compares the source map generator, the decoder, the source mapper, the line tables, the number operators and the evaluator for constant expressions on random input, the maps of all baselines and
  the initializers of the test suite. `--only NAME` runs one group, `--seed N` and `--count N` choose the random input.
- `node tools/oracle/program/blood.mjs` loads programs and compares the files and their order, the texts of `--explainFiles`, what each name in each file leads to, the project references, the package names, the links between folders, and all
  errors that don't need a checker. It takes the scenarios of the test suite, random projects in memory and on the disk, projects with content mappers that run, and edits of one file. Each is loaded
  with one thread and then with four, twice. `--group NAME` runs one group (`commandBaselines`, `caseScenarios`, `withRealLibs`, `edited`, `special`, `random`, `randomOnDisk`, `mappers` or `randomMappers`), `--seed N` and
  `--count N` choose the random ones, and `--project CONFIG` loads an installed project. Go walks some maps in random order. Where Blood differs in fewer than 50 projects, Go runs 100 times more, and one of its answers has to match.
- `node tools/oracle/contentmapper/blood.mjs` starts content mappers that answer, fail, are slow, send broken messages, print too much or end early, and compares each result and error. It also compares
  random span maps, messages and frames. It takes about a minute and leaves no process behind. `--group NAME` and `--name TEXT` select scenarios.
- `node tools/oracle/checker/blood.mjs` asks three fresh checkers for each program about all symbols, types, signatures and errors, each in another order, and compares the answers (`tools/oracle/checker/dump.go` says what is asked). Its groups are `tests` (the 15,547
  compiler and conformance scenarios), `mixed` (several tests put together), `random`, `modules` (random modules that export each other) and `libs`. `--group NAME` runs one, `--every N --from N` a part of the tests, `--count N` and `--seed N` choose the mixed and random ones, and `--files FILE` runs the
  scenarios in a file. A question that reaches a function of a later part is left out, and the output counts these for each function. Read the lines with `===` and not only the counts: a program that differs in one of three orders is a real difference.
  Go overflows its stack on a few random programs, and those are left out too.

To fuzz, point `ORACLE_GO` and `ORACLE_RS` at the two binaries that a script builds in `target/blood-oracle/bin` and run
`node tools/fuzz/parser.mjs`. Rerun a finding a few times: Go picks spelling suggestions in random order, so it
can differ from itself.

`gen-blood.mjs` in `tools/gen-ast`, `tools/gen-tsoptions`, `tools/gen-locale`, `tools/gen-libs`, `tools/gen-contentmapper` and `tools/gen-checker` writes the generated files, which start with `Code generated`. Never edit those.
`tools/gen-check.sh` runs all of them, too: it writes the files and fails if one has changed. With `--check` they only compare.

## Layout

One package, one namespace per Go package, and one folder per namespace, directly in `blood/`. Go's package `compiler` is `program` here,
because Blood keeps the name `compiler` for itself. `vfs` has `osvfs`, `cachedvfs`, `iovfs`, `vfstest`, `internal` and `walkdir` of Go in one
namespace, because they are the variants of one enum.

A file has one subject and is named after it, in snake_case: `parser/arrow_functions.blood`. No file has the name of its folder. A Go file of a few hundred lines
stays one file (`resolver.go` is `module/resolver.blood`); a longer one is split by subject. Tests are in `*_tests.blood` beside the code.
A generated file is known by its first line, `Code generated`, and not by its name: most are called `*_generated.blood`, and some are
named after what is in them, such as `ast/kind.blood`.

The programs in `oracle/` print what the comparisons need: `oracle.parser`, `oracle.binder`, `oracle.module`, `oracle.tsoptions`, `oracle.program`,
`oracle.contentmapper`, `oracle.sourcemap`, `oracle.printer`, `oracle.modulespecifiers`, `oracle.astnav`, `oracle.pseudochecker` and `oracle.checker`. All but the first and `oracle.contentmapper` also measure (see their `main.blood`).
`oracle.binder` takes a mode (`parse`, `both`, `bind`, `load`, `resolve`, `visit`, `climb` or `containers`), rounds and threads, and
`crates/tsrs_binder/examples/binder_oracle.rs` does the same work in Rust.

## How Blood code is written here

Blood's own guide decides: `blood guide` (`style`, `naming`, `traps`, `testing`, `perf`), then `docs/style.md` of the Blood repository. The same answers as Go come first, then
speed, then style. Before you write a helper, search the standard library: `blood map --sig 'std.*' | rg WORD`.

- Every item, method and field has `pub` or `priv`. A free function, constant or type is `priv` if only its own namespace uses it, even from several files. A method or constant of a
  type is `pub` if another file uses it, also if the type is `priv`: Blood shows a `priv` one only to its own file. Other namespaces can hold a value of a `priv` type that a function gives them, but can't write its name. If one needs the name, make
  the type `pub`. `vfs.FileInfo` and `evaluator.Value` already are, because callers in Go name or take apart what they get.
- A field is `pub` if another file uses it, or if another namespace writes the struct as a literal or takes it apart in a pattern. One `priv` field closes both, even if it has a default and the literal leaves it out. So all fields
  of an options struct are `pub`. `blood check` refuses such a literal, but not a read from another namespace, so look for reads yourself.
- No semicolons. `.Some(x)` and not `Option.Some(x)`; if the compiler finds no type, give the `let` one. The full name stays only where there is no `let`, such as a `return` inside a closure.
  A short guard, match arm or argument list stays on one line of up to 120 columns. Comments keep to 120 columns too, and code may be wider where a break reads worse.
- Go's names stay, in snake_case. A name that repeats its namespace loses that part (`printer.Printer` stays, `PrinterOptions` is `printer.Options`), and `opts` is `options`.
- No variant is called `None`: say what is absent (`.Unset`, `.Absent`, `.Synthesized`). Sets of flags keep Go's `NodeFlags.None`, which is a constant and not a variant.
- A function takes at most one `bool`; two or more become an options struct with defaults, so that a call names what it turns on.
- A number that may be missing is an `Option`. No number means "none" by itself. Where many are stored and the number is never the largest `u32`, it is an
  `Option<std.NonMaxU32>`, which is as small as a `u32` (Blood can't compare two of them with `==`, or derive `Eq` for a struct with one); elsewhere `Option<u32>` or `Option<u64>` is fine.
- A struct of more than 64 bytes isn't `Copy`. Copies of one are visible as `.clone()`.
- A byte that stands for a character is written as one: `'{'` where a `u8` is expected, and not `0x7b`.
- Don't write `let _ =` for a result that nobody needs, except at the end of a block or where the lint asks for it. A function whose result no caller reads returns nothing, unless Go's returns it and a later part needs it.
- `///` says what the signature doesn't. `//` says why.
- A test has a sentence as its title and checks one thing.

### Exceptions

- **Ids have public numbers, and 0 is nil.** `NodeId`, `ListId`, `SymbolId` and the others are places in a vector of words (["Tree"](#tree)), and Go's nil is word 0. Blood's guide would hide the number
  and wrap the id in an `Option`. Here a list of nodes is read as the plain words that it is, and maps use the number as their key, so other namespaces need it. Write `Option<NodeId>` where Go's pointer may be nil, and
  `NodeId.NONE` only where the answer goes back into a word.
- **Numbers that stay special:** `core.NO_POS` is Go's position -1, the `MISSING_*` of source maps are Go's constants, and `std.u64.MAX` is a real upper limit for "read as much as there is". `MAX_INDENTATION` in the printer is Go's limit, where a text counts as not indented. Two are bounds
  inside one calculation and no missing values: `PathState.lowest_depth` starts above every depth, and the walk of `vfsmatch` counts down from a number that it never gets through. A `core.SyncMap` stores plain
  `u32`, so a missing value is written there as `std.u32.MAX` and read back with `std.NonMaxU32.new`.
- **Two reserved values in hot tables.** `ast.NO_SLOT` is 255 in tables with one byte for each kind of node, where an `Option<u8>` takes two. `scanner.Glance.UNKNOWN` is two words that
  the parser compares for nearly every token, and its place past the end of every file answers the next glance without a test.
- **0 in the words of a tree, in `core.IdMap` and for the default of a `core.LinkStore`.** The first two are vectors of plain words where most places are empty, and a new one is all zeros. `IdMap.get` gives the 0 to its caller, and
  the accessors of a tree return an `Option` where Go has a pointer. A `LinkStore` keeps the value that new links start with in its first place. `find` gives that place, 0, for an id without links, so that a caller reads the
  default without a test, as Go reads the zero value of a map. It is a place to read and never one to write. An `ast.NodeId` in a record of links is a word like those of a tree. A number that says where
  something else is, such as `NodeLinks.extra` in the printer, is an `Option<std.NonZeroU32>`, which is as small as a `u32` too. `TextWriter.range_of`
  and `range_of_list` give the range 0 to 0 for what was never written, which Go reads from its maps.
- **An empty text, an empty list, `Kind.Unknown` and `core.Text.EMPTY` where Go has them for "none".** Go has no options for strings, and paths, names and options go through the code as its empty string. The port keeps that, and the
  comment of a function or field says what empty means there. Something that Go has as a nil pointer is an `Option`. So is a number, unless it is in this list, and a text if empty is a real answer beside "none".
  About 120 older places don't follow this yet, most of them with an `ast.NodeId.NONE` or a zero of our own. The pull request that added this section lists them. Change one when you work on its file, and
  measure it if it is hot.
- **A flag beside the value that it belongs to** stays where Go has both, or where the value is memory that is used again, such as `printer.Printer.has_generator` or `has_cached`.
- **Generated code has members that nobody calls yet.** The generators write the accessors, factories and tables of all of Go's nodes, and some of Go's functions wait for a later part. `blood lint --dead` lists
  them. Don't delete them. Delete what isn't from Go and isn't used.
- **Files with the same first word stay in one folder**, such as `printer/emit_*.blood` and `tsoptions/tsconfig_*.blood`. Blood's guide folds three or more into a
  subfolder that keeps the namespace. Here a folder holds one package of Go, so that a file is as easy to find as Go's file of the same name.
- **Names of Go that the lexicon wouldn't choose** stay if they are part of the port, such as `make_directories` or `get_resolved_module`. `get_` is dropped only from functions that Go doesn't have.
- **Files above 800 lines** are fine if they have one subject. The longest are `parser/types.blood`, `ast/subtree_facts.blood` and `printer/emit_context.blood`.
- **Rules of the lint that are off.** `blood-lint.json` can only turn off a rule as a whole. These want to merge, rename or regroup functions that are Go's, and then nobody could compare them with Go side by side:
  - `forwarding_twin`: Go has `X` beside `XEx`, `XWithDiagnostic` or `XWithOptions`. `Ast.set_loc` stands for Go's `node.Loc = loc`.
  - `lex_try_parse`: Go's `tryParseX`, `TryParseVersion` and the like.
  - `trivial_alias`: three names of Go in the printer, such as `emitModuleExportName`, and `ParameterList` do the same here as another function. `Binder.bind` is the form of `bind_inline` that isn't inline, for speed.
  - `shared_core_fan_in`: one private helper for many functions of Go, such as `EmitContext.new_operation`.
  - `too_many_params`: the generated `EmitContext.update_method_declaration` takes all parts of the node, as Go's does.
  - `default_boilerplate`: messages whose name starts with `DEFAULT_`, such as `diagnostics.DEFAULT_LIBRARY`. They are no default values.

  A twin, an alias or a `try_parse` that Go doesn't have is still wrong here, though the lint no longer says so.
- **Kernel lines** (`// Kernel:`, `// Reference:` and `// Test:`) go at the top of a file whose hand-tuned code replaces a slow version that is still there to compare with. They name that version and the test that compares them by its title, so change
  all of them together.

### The shorter form was slower

Each was tried and measured in instructions, and `Loaded.redirect` in memory. Leave the longer form, or measure again with a newer Blood. A small change in one file can also change what the compiler puts inline in another
file. So look at the machine code of the slower function before you blame a line. And the time of a short loop can change by up to a third with about the same instructions when other
code in the program changes. In the one case that we followed, the processor read a value back right after storing it. It guesses by the address of the code whether it has to wait, and a wrong guess
throws the work away ([Speed](#speed)). That is why instructions decide, and not time. The numbers are from 0.0.29. They were not measured again with 0.0.30, which makes the same programs from the code that is here, except for one of our test programs ([Speed](#speed)).

| Where | The form that would be usual | Cost |
| --- | --- | --- |
| `end_of_ascii` in `ast/position_map.blood` | `std.bytes.find_non_ascii` | 2.4 times on Cyrillic text |
| `core.utf16_len` | `std.bytes.find_non_ascii` | up to +2.0% on source maps |
| `sourcemap.first_from` | `std.slice.partition_point` | +1.6% to +7.0% on mapped positions |
| `printer.State.EMPTY` | `State {}` | +0.1% to +0.7% in every row of the printer |
| `tspath.is_normalized_slashes_relative_path` | `find_byte_opt` | up to +0.67% in the resolver |
| `tsoptions.find_name` | `std.slice.binary_search_by` | +1.9% on command lines |
| `program.Loaded.redirect` | `Outcome.Redirected(u32)` | +1% memory for a program of 3,000 files |
| `spanmap.Place`, with an `Option` and a `bool` | an enum with `Inside`, `After` and `BeforeAll` | 12% more time on spans, with 1.3% fewer instructions |

## Tree

- `ast.Ast` holds the trees of the files one parser read. Nodes, lists, symbols and flow nodes are runs of words in one flat
  vector, and `NodeId`, `ListId` and the others are indexes into it plus the base of the `Ast` ("Threads and checkers"). Index 0 is
  Go's nil. Go's `*Node` that can be nil is `Option<NodeId>`.
- A node is a header of four words (kind and length, flags, position, parent) with its `u32` slots right after it, and then the
  fields that the binder writes. `Ast.end` adds the length to the position; a node whose length does not fit in its bits has its end
  in `Trees.lists`. The generator decides the slot order and writes one accessor per field: `a.binary_expression_left(n)`.
- A list has a header of three words (count and list bits, position, end) with its nodes right after it, and after them the
  modifier flags if it is a modifier list. It has no parent: a node in a list stores the node that has the list.
- Functions that only read a tree are methods of `Ast<S>` with `S: TreeStore`, so the parser, the binder and the checker share
  them. `Ast` alone is an `Ast<Trees>`, the only one that can be changed.
- `ast.SourceFile` is the tree plus `FileInfo`, the fields of Go's `SourceFile`. Its slices (imports, diagnostics, pragmas)
  are runs in `Trees.lists`, because most files have none.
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
- The parser passes itself as `mut` to function values, as Go does. Blood 0.0.30 rejects that for a struct with a `[u8]`
  field, whose bytes the function could write. It also rejects a read-only `view [u8]` field, which is a bug
  (anomalyco/blood issue 244). So the scanner has no text: each of its functions that reads one gets it as the argument `src`.
  The parser passes `p.ast.padded_source(p.file_text)`, the text in the tree and `core.PADDING` after it. A text is in memory once.
- The scanner builds a computed value (a string with escapes, a number) at the end of its pool. When a statement starts and the pool
  has more than 64 kB, the parser empties it, because the tree has its own copy. It must not do so while a saved scanner state may come back:
  code that saves a state and then parses something that can have a statement in it adds 1 to `held_states` until it is done.
- Go makes a node and then calls `finishNode`. For the most frequent kinds the parser calls `new_finished_x` instead, which
  takes the range and the flags too. `FINISHED` in the generator lists these kinds. Those for tokens, identifiers and
  literals are written by hand in `ast/tree.blood`.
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
- Parameters can't be reassigned. Go's functions that change one start with a local of another name here, such as `let at = pos`.
- A function takes at most one `bool`. Where Go has more, they are fields of an options struct with defaults, such as `parser.ModifierOptions`.

## Symbols and flow nodes

- A `SymbolId` names eight words in the `Ast` that made the symbol. The fields that few symbols have (members, exports, export symbol) are in
  three more words that a symbol gets when it needs them. A flow node takes three words.
- A `TableId` names a symbol table: entries of hash and symbol in the order of insertion, and an index by hash when it has
  room for more than eight. Iteration follows insertion, as Go's `SymbolTable` of the pinned commit does.
- A `NameId` names two words with the place of a text. The names that Go starts with `\xFE` are in the first words of every `Ast` with the
  same ids, so `ast.NameId.DEFAULT` can be compared as a number. Two other ids may name the same text: compare them with `same_text`,
  or look up `Ast.name_at(id)`, which has the hash. An identifier keeps the hash of its text, so `identifier_name(n)` is only a read.
- If a table has a symbol under another name than its own, a small symbol with `SymbolFlags.NameProxy` stands in the entry. The functions
  of `ast/symbol.blood` hide it.

## Threads and checkers

### Decision

All nodes, symbols, flow nodes and texts of a program are named by one kind of absolute 32-bit id. One `Ast` is the unit that one thread
fills and that all threads read later.

1. `IdSpace.take(words)` gives each `Ast` an aligned range of ids whose size is a power of two. A range costs no memory. All ranges of a
   program share 2^32 ids. The range of an `Ast` cannot grow later. `oracle.binder.main` gives each parser thread 2^28 ids and each reader 2^22.
   No range has the first 2^20 ids, because id 0 and the internal names mean the same in every `Ast`.
2. A parser thread parses into its `Ast` and then binds it with one `Binder`. No other thread sees it meanwhile.
3. `Forest.new(trees)` takes all of them. From then on nobody can change them: `Forest` has no function that does, and a thread gets it through
   `std.sync.Shared`, which only lends it for reading. There is no lock and no copy.
4. Each checker thread calls `forest.open()` once. The `ForestReader` has a table with the words of each block of 2^20 ids, so a read is one
   look at the table and one at the words.
5. A checker has its own `Ast` for the nodes, symbols and names that it makes. `own.with_forest(reader)` reads both: an id tells where it
   belongs. So a new node can have a child from a file, and a merged symbol can point to declarations of several files.

The rules that follow for the checker:

- `Checker` is one struct and its functions are methods with `mut c: Checker`. The program is a second parameter, `p: Program`, and not a
  field, because Blood does not let a function change `c` while it reads through a view in `c`. `c.at(p)` makes the reader for one expression.
- A callback that needs the checker gets it as an argument: `{ mut c, node => ... }`. Collect the children of a node first if the callback changes
  `c`, as `binder/checker_tests.blood` does. That test is a small checker with all of this in it.
- A checker changes only its own `Ast`, so it copies a symbol or a table of a file before it changes it, as Go's `cloneSymbol` does. `table_set_shared`
  puts a symbol of any `Ast` into a table of the checker. `table_set` and `table_get_or_reserve` read names in one `Ast` only: they are for the binder.
- Go up with `climb` when only the kind decides where to stop, and otherwise with `find_ancestor`, whose callback gets the kind. Both look at
  the table of blocks once and not at each step. `get_source_file_of_node` does not go up at all for a node of a parsed file: an `Ast` keeps where the nodes of
  each file end (`Ast.end_part`). It goes up for nodes that a checker made and while the file is still being parsed.
- `new_modifier_list` and `modifiers_to_flags` read the kinds of the nodes. For nodes of a file, get the flags from the reader of both and make
  the list with `new_modifier_list_of`.
- What a checker knows about a node or symbol is in a `core.LinkStore<V>`, found by the id. `core.IdMap` holds one number per id. A map takes
  no memory while it is empty, then 36 kB, and 16 kB more for each range of 2^20 ids in which it has an entry, wherever that range is.
  Types belong to one checker, as in Go, so put them in vectors of the checker and name them by index. Do not use a `FlowId` as a key: the
  map keeps ids apart that differ by 4 or more, and a flow node has three words.
- `Parser.jsdoc_of_shared` parses the JSDoc of a node into the checker's own `Ast` the first time the checker asks. Each checker that asks parses it
  again. The range of the checker needs room for those comments, and its `Ast` keeps a copy of the text of each such file.
- The resolvers are generic functions over a trait. A method of the trait is a hook of Go's struct, and one that Go may leave nil has a
  default.
- `Ast.subtree_facts` and `Ast.deep_clone_reparse` work on an `Ast` that can be changed. `EmitContext.deep_clone_node` copies a tree of a file into the `Ast` of the checker ("Nodes made by code").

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

The user accepted the slower walks up (`climb` and `containers`) for now, on 2026-12-30.
The checker of part 2d1 as a whole is faster than Rust ("Numbers for the checker"). Measure again in part 2e2, when narrowing and statements walk more. One way is left to try: a table per file with the container of each node, which takes memory and code. Raw pointers from `std.Unsafe` are not
possible, because Blood accepts them only in functions that hand nothing out.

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
- For the checker: one vector for the trees of all files (no gain, three times the memory for a moment), accessors that read several words with one look (the binder and the printer got slower), reads of the checker's own words put inline,
  a choice of the tree without a branch (20% more instructions), LLVM 23 instead of the one that Blood has, and pages of `core.IdMap` with all slots (up to 1% more instructions and 5% more memory for the library files).
- Searching for the end of a comment in blocks of 64 bytes instead of 16: 2% fewer instructions on the libraries and no less time.

## Nodes made by code

The checker, the transformers and the language service make nodes that don't come from a file. All of them use `printer.EmitContext`, and the printer reads what they made.

- An `EmitContext` has its own `Ast`, `e.own`, whose range of ids comes from the `IdSpace` of the program, and tables with what Go keeps in the maps of its `EmitContext`: originals, emit flags, ranges, comments, helpers, generated names.
  One thread has one. The files are a `ForestReader` and a parameter `f` of each function, never a field. `e.at(f)` reads both.
- A new node may have children from a file. They stay as they are, with their old parent, so nothing is copied or locked, and four threads can change and print the same files at once (`printer/print_tests.blood`, whose expected lines come from Go).
  A new node has no parent, the flag `Synthesized` and no position, as in Go.
- `e.own.new_x(...)` makes a node from ids. If a text is involved that isn't in `own` yet, use the functions of `printer/factory.blood` (`e.new_identifier(bytes)`), and `e.new_identifier_from(f, node)` for Go's `NewIdentifier(node.Text())`.
  `e.update_x(f, node, ...)` returns `node` if no child is another one, and otherwise a new node with its range, its flags and `node` as its original. `gen-blood.mjs` writes both.
- A transformer is a type with `impl NodeVisitor<State>`. The type is a small value that says which visitor it is, and the state is a parameter, because Go's transformers have several visitors with one state. `e.visit_each_child(VISITOR, mut state, f, node)` works from the
  tables of the generator. The hooks have the names of Go's `NodeVisitorHooks`. `has_scopes` chooses between Go's two constructors.
- `e.reset()` between files drops the nodes and the tables and keeps the memory. All ids of nodes of `own` mean something else afterwards. Do not keep one, neither as a key of a table nor as a value, and make a new
  writer for the change tracker, which knows nodes by their ids.
- `let kept = e.mark()` and later `e.reset_to(kept)` drop only what came after `mark`: the new nodes, and what became known about any node, also about one of a file. The older new nodes themselves and their originals must not change in between, but they can be
  printed and cloned. In Go, what is known about the node of a file stays for as long as the context. Only the last mark counts, so a cache can move its mark forward for ever.
- A copy of a `SourceFile` starts without diagnostics. `e.at(f).found_lists_of(copy)` has the ones that it gets, and `lists_of(file)` what it shares with the original, such as its references.
- `e.deep_clone_node(f, node)` is Go's `DeepCloneNode`, `e.clone_node(f, node)` its `node.Clone`. The second one costs little: it copies the words.

What the node builder (2d2) must do:

- Go's node builder makes its nodes in an `EmitContext` that its caller passes, or in a new one. Do the same: `mut e: EmitContext` is a parameter of the node builder. The checker owns one for texts in diagnostics. For the declarations of
  a file, the transformer passes its own, because the nodes end up in its tree.
- Go's `getNodeBuilder` lets go of the memory of the nodes after each text, and the garbage collector keeps those that `serializedTypes` still has. A cached type isn't always what a new run would give (`symbolDepth` cuts a deep one), so the cache
  can't be dropped. After the outermost text, and never after a nested one, whose nodes the outer text still needs: call `e.clear_display_type_arguments()`, and
  then `kept = e.mark()` if this text put a node in the cache, and `e.reset_to(kept)` if not. The mode `kept` of the comparison does the same.
- That keeps all nodes of a text that put one in the cache, and Go keeps only the cached ones. Rust keeps the nodes of all texts until the end. So take a range of ids that is large enough (`IdSpace.take`), and measure how much stays when the checker runs. If it is too much, copy the cached nodes to the place of the mark instead of moving the mark.
- The nodes and symbols that live as long as the checker belong in the `Ast` of the checker, and not in an `EmitContext`. A reader has room for two trees, a forest and one own `Ast`. If the node builder needs to read synthetic nodes of both at once, add a third view to `ast.Both`
  and measure it: its test for "not in the forest" is the slow way already.
- If a table of the checker has a node of an `EmitContext` as a key or a value, clear it together with the context, or keep the nodes with a mark. `links` of Go's node builder has both: its keys are mostly nodes of files, and its values have the cached nodes.
- Keep one `Printer` for each set of options and call `reset(options)` before each text. Go makes a new one each time. It must be done after a `reset` or `reset_to` of the context, since the printer remembers names by the ids of nodes. If it is missing, the
  next `write` stops the program. `Printer.new` is cheap too, but starts without memory for texts.
- `p.set_symbol(identifier, symbol)` is Go's `IdToSymbol`. With `w.record_parts()` the `TextWriter` writes down each piece with its kind and symbol. That stands for the writers that Go's language service and baselines implement themselves.
- Go's interfaces `EmitResolver` and `EmitHost` have no counterpart: code that uses them can name the checker and the program. Their result types are in `printer/emit_resolver.blood`, and the `SymbolTracker` is a trait in `nodebuilder`.
- A generated name differs from all names in the file (`e.is_file_level_unique_name`). They are collected once for each file. No one sets Go's `HasGlobalName`, so it is left out.

## Printer and source maps

- Go's writers are classes behind an interface. Here `TextWriter` is one type with a mode, and the semicolon that is held back is a flag of it. Go's `PrintHandlers` are built in: a writer in the mode `ChangeTracker` gets the positions of all nodes, and
  `p.map_positions_of(file)` leads a source map through the span map of a content mapper.
- `enter_node` looks once for all that the context knows about a node, and not at all if it knows nothing about any.
- A name or a literal whose text is in the tree as it is in the source goes to the output without a copy. `push_text_of_node` decides for the others.
- `text_file` is the file whose text the printer reads. It isn't the current file if that is a changed copy.
- Lines and columns for a source map are found from the place before, and for a file of ASCII text without looking at the text. In Go and Rust the time grows with the square of the length of a line.
- `Generator` refuses what Go refuses. The printer never gives it such input, so there it stops the program.

### Not the same as Go

- `visit_each_child` calls the hooks for nodes, tokens, lists and modifiers only for a child that is there. In Go, a hook gets nil for an absent one and could put something in its place. All hooks of Go (`emitcontext.go`, `changetrackerwriter.go`,
  `deepclone.go`, `nodecopy.go`, `tokens.go`, `span.go`, `selectionranges.go`, `encoder.go`) give nil back and do nothing else. The hooks with another purpose (`hook_parameters`, `hook_function_body` and so on) are called as in Go.
- `**` of the evaluator gives the bits that Go gives on arm64, on every processor, as in Rust. On amd64 the last bits of Go's answer can be others, and for a base below 2^-1022 its logarithm is wrong. `tools/oracle/sourcemap/blood.mjs` has the rule
  for the comparison there.
- The printer does not check that a name belongs to the current file (`emitIdentifierText`). That would be a walk to the root for each name.
- Go makes a token for the dot of a property access without one. No one can see it, so it isn't made.
- Go adds `NoSourceMap` to the emit flags of a function body while it prints. Here the printer passes that on without a change of the context.
- As in Go, some files stop the printer: a `JSImportDeclaration` (`emitStatement` has no case for it), JSDoc nodes, and some incomplete files with `preserveSourceNewlines`. Emit must take JavaScript imports out first.

### Numbers for the printer

Rust / Blood, medians of runs that took turns, on an M-series Mac. The first three lists have files that nothing was tuned on; the large files are generated.
The time and the instructions are for one round over the list. The memory is the peak of the process with the trees of the files.

| List | Work | ms, 1 thread | ms, 4 threads | Million instructions | MB, 1 thread | MB, 4 threads |
| --- | --- | --- | --- | --- | --- | --- |
| Small tests | comments | 17 / 9 | 7.64 / 3.73 | 274 / 187 | 56 / 11 | 59 / 12 |
| Small tests | plain | 12 / 5.35 | 5.13 / 2.29 | 167 / 107 | 56 / 11 | 58 / 12 |
| Small tests | maps | 27 / 17 | 11 / 6.73 | 464 / 349 | 61 / 12 | 66 / 13 |
| Small tests | clone | 17 / 13 | 7.38 / 5.36 | 272 / 236 | 17 / 13 | 23 / 14 |
| Small tests | update | 31 / 24 | 13 / 9.83 | 528 / 454 | 19 / 14 | 26 / 15 |
| Tests with much code | comments | 38 / 20 | 19 / 10 | 613 / 408 | 57 / 18 | 62 / 20 |
| Tests with much code | plain | 26 / 12 | 13 / 6.04 | 371 / 237 | 56 / 18 | 61 / 20 |
| Tests with much code | maps | 52 / 33 | 27 / 17 | 936 / 707 | 67 / 19 | 69 / 21 |
| Tests with much code | clone | 38 / 27 | 20 / 14 | 587 / 489 | 29 / 21 | 41 / 26 |
| Tests with much code | update | 58 / 47 | 30 / 24 | 1,040 / 921 | 32 / 23 | 48 / 28 |
| Library files | comments | 5.74 / 3.99 | 4.03 / 2.68 | 102 / 80 | 11 / 6.88 | 15 / 7.94 |
| Library files | plain | 3.2 / 1.95 | 2.25 / 1.22 | 56 / 40 | 11 / 6.82 | 13 / 7.85 |
| Library files | maps | 8.6 / 6.66 | 6.02 / 4.64 | 163 / 140 | 15 / 7.3 | 19 / 8.59 |
| Library files | clone | 5.11 / 3.89 | 3.77 / 2.86 | 90 / 77 | 11 / 8.63 | 16 / 10 |
| Library files | update | 9.8 / 8.53 | 6.88 / 5.9 | 180 / 171 | 14 / 9.7 | 21 / 12 |
| Large files | comments | 211 / 111 | 86 / 47 | 4,281 / 2,774 | 163 / 119 | 174 / 126 |
| Large files | plain | 140 / 63 | 56 / 27 | 2,647 / 1,621 | 160 / 118 | 176 / 125 |
| Large files | maps | 302 / 196 | 131 / 87 | 6,637 / 4,860 | 222 / 133 | 220 / 149 |
| Large files | clone | 236 / 171 | 112 / 81 | 4,304 / 3,786 | 190 / 154 | 279 / 211 |
| Large files | update | 377 / 283 | 174 / 130 | 7,540 / 6,412 | 251 / 165 | 307 / 211 |

- "Comments" and "plain" print with and without comments, "maps" with a source map too, "clone" copies the whole tree first, and "update" changes each name and prints the new tree with a source map.
- With profiles of the other half of the files (PGO), Blood takes 0.41 to 0.94 of the time of Rust with its own profile, and 0.60 to 0.9985 of the instructions. The closest is "update" on library files, where the instructions are as good as equal.
- What helped most: one look for all that is known about a node, no copy of a text on its way to the output, places on a line counted from the place before, and copies of a node as words.
- A walk that changes nothing pays for the search for children. `CHILD_VISITS` of the generator says for each child which hook it needs, so that there is one loop and no `match` on the kind.
- Without gain: to copy the children of a node out before the visit. A view of the words of a node of a file stays valid while `own` grows, and is faster.

### Numbers for source maps and constant expressions

| Work | ms | Million instructions | MB |
| --- | --- | --- | --- |
| Write a map with 10 mappings, 300,000 times | 230 / 130 | 4,692 / 3,199 | 2.5 / 1.9 |
| Write a map with 200,000 mappings, 100 times | 200 / 160 | 5,544 / 4,677 | 9.4 / 4.2 |
| The same with names and source texts, 60 times | 340 / 300 | 6,921 / 5,523 | 21.2 / 12.4 |
| Write a large map as a data URL, 60 times | 470 / 330 | 10,626 / 5,719 | 21.2 / 15.9 |
| Read 10 mappings, 2,000,000 times | 310 / 110 | 6,448 / 2,987 | 2.4 / 1.9 |
| Read 200,000 mappings, 100 times | 280 / 110 | 6,207 / 2,928 | 5.8 / 4.1 |
| Map 50,000 positions, 30 times | 370 / 180 | 5,613 / 2,038 | 13.4 / 8.5 |
| Map 5,000 positions on one line, 5 times | 550 / under 10 | 11,407 / 48 | 4.1 / 2.8 |
| 5,000 expressions, 4,000 times | 200 / 150 | 3,712 / 3,407 | 3.8 / 3.2 |
| The same with numbers only, 2,000 times | 490 / 380 | 9,633 / 9,401 | 5.4 / 4.2 |
| The same with strings, 1,200 times | 360 / 310 | 7,041 / 6,955 | 45.7 / 4.1 |

"One line" has all mappings on one line. Rust searches from its start for each position, so its time grows with the square of the length.

## Files and threads

- A thread entry can use only services that threads may share, such as `std.sys.Fs` and `std.sys.Threads`. Write `needs { std.sys.Fs }` on the entry function
  and on the function that starts the thread. `provide` works only in `main` and in tests.
- Start a thread with `std.sys.Thread.spawn(job, .{ stack_bytes: .Some(512 << 20) }, entry)`. The stack takes memory only where the thread touches it.
  Its argument and result must be `std.Portable`. `oracle.parser.on_threads` starts and joins them, and `oracle.binder.main` has the rest of the pattern: `std.sync.Shared` and a counter for the next file.
- Read each file on the thread that parses it, as `read_source` in `oracle.binder.main` does: open it, ask the open file for its size, read onto the
  end of the vector that `Ast.take_source` gives, put it back with `Ast.put_source`, and call `parse_added_source_file`. So no text is copied.
  Asking for the size by path walks the path once more, which costs about 15,000 instructions per file.
- Call `Ast.reserve` once per thread before the first file, for more source than you expect (`UNKNOWN_SOURCE` is 16 MB, which reserves 512 MB of addresses).
  Memory that is never touched costs neither time nor memory. An `Ast` that has to grow copies its words and has both copies in memory for a moment.

## Files and module resolution

- `vfs.FS` is an enum: the disk, a file system in memory, or a cache around one of them. Everything that may ask the system says `needs { std.os.Libc }`. An overlay for
  the language server is one more variant.
- `FS.cached(fs)` is Go's `cachedvfs`. Threads share it. A real path is that of the directory, which is
  in the cache most of the time, and one `lstat`. `clear_cache` frees everything, and threads may go on while it does.
- A file that is in a list that the cache has of its directory exists, without a question to the system. Go asks once more for each file of an "include", and this only for the first one in each directory: some can be listed and not used. In a project of 3,000 small files that was 13% of the time. After the
  cache has removed a file, it doesn't trust its lists until `clear_cache`. If another program removes a file of an "include" just before it loads, Go reports it as not found, and here
  the program is without it and has no error.
- `core.SyncMap` is the map behind the shared caches: many shards with a lock each, from bytes to a number. 64 are enough for most caches. The two of a resolver that several threads use have 256: with 64, four threads that found everything there took 1.23 times as long. Never call the system inside a lock.
- `packagejson.InfoCache` keeps each `package.json` once for all resolvers. `get` returns an `Info` that you release. `list_entries`
  is Go's `Range` and `PackageJsonCacheEntries`, with each directory as the first caller wrote it.
- A `module.Resolver` has no file system. Each call gets a `ResolutionHost` with the file system and the `InfoCache`, so several projects can share both.
- Make one `module.Importer` for each file and ask for all of its names with it: it has the hash of the directory.
- The answer is a number. The same number means the same result, for modules and for type reference directives, so a program can keep an array from this number to its file
  and look at each result once. A result with diagnostics always has a number of its own. Read results with a `ResultReader`, one for each thread. `with_result` is for a single one: it takes
  a lock and counts, and threads that read the same results with it wait for each other.
- `Resolution` keeps its texts and flags in one run of bytes and has a function for each field.

### Not the same as Go

- Three inputs crash Go. (1) A key such as `./a*a` in `exports` with the name `./a`: the slice is out of range. Here the key doesn't match. (2) `"imports": { "#a": "#a" }`: endless
  recursion, here too. If the name grows at each step (`"#*": "#x*"`), Go also takes all memory of the computer. (3) A type reference directive for which `typesVersions` names a JavaScript file: "expected a TypeScript file extension", and an `assert` here.
- With the cache on, a real path starts from that of its directory in the cache. So if a link to a directory is removed or changed while the cache is on, a path through it
  that nobody asked for before still gets the old real path. Go asks the system for each path. The Rust version does what is done here, and it saves most `lstat` calls.
  Clear the cache after such a change. A directory that led nowhere is asked for again, as in Go. Links that are followed through the cache don't count toward the
  limit of the system (40 on Linux). A file behind more of them isn't found here either, but its real path has an answer.
- What a thread worked out before `clear_cache` is never stored after it. Go stores it, so a file that was removed before the clear can be there again in the cache.
- If a `package.json` is created while two threads look for it, the one that read it uses it here. In Go it can get the "missing" of the other one and then stops at that
  directory, once.
- `get_entrypoints_from_package_json_info` lists directories one after another. Go reads them ahead on several threads, also some that it then skips because a link led
  there before. The answer is the same, but Go's cache then knows directories that this one asks for later.
- `FS.from_map` stops if a file is below a link. Go takes it, finds it and can't open it.
- If a file grows while it is read, the text may end where the file ended before. A file of the size that `fstat` gave needs one `read` here, and Go makes a second one to see the end.
  If files are added to a folder with more than 1,024 names while it is removed, `remove` can fail where Go lists the folder again.
- `FS.os` looks at the case of the disk at each call, since a program has no global state. Call it once in `main` and pass the result on.
- There is no limit on how many files are open at once. Go needs one because thousands of goroutines can read. Here each thread has a file or a few directories open, so
  use the threads of the pool and not one for each file.
- `change_times` fails for a name that isn't UTF-8, and so does the real path of a link with such a name on a Linux without `/proc`: `std` takes only text for these two calls.
- A file in memory gets a count of the changes as its time, so that two runs are the same. Go takes the clock.
- Not compared: the Windows paths on a disk, and network paths.

### Numbers for module resolution

Medians of 5 interleaved runs on an M-series Mac, on the names that the sources of nuxt import (18,431, of these 4,222 of packages and 108 type references), from the
real disk. "Files cached" keeps the file system's cache between rounds, "packages" also the `package.json` files. Instructions and memory are for the whole
run, which repeats the filled states 3 to 100 times (type references 20 times as often).

| nuxt, without PGO, Rust / Blood | ns per name, 1 thread | ns, 4 threads | M instructions, 1 thread | MB, 1 thread | MB, 4 threads |
| --- | --- | --- | --- | --- | --- |
| all names, nothing cached | 18,372 / 14,088 | 5,435 / 4,167 | 3,341 / 2,500 | 62.7 / 56.5 | 64.4 / 57.5 |
| all names, files cached | 7,641 / 5,923 | 2,357 / 1,785 | 7,821 / 5,988 | 126.5 / 57.8 | 129.2 / 59.8 |
| all names, files and packages cached | 3,250 / 2,170 | 957 / 685 | 6,778 / 5,002 | 91.2 / 57.9 | 95.4 / 59.1 |
| all names, results cached | 71 / 52 | 22 / 17 | 4,735 / 3,712 | 62.6 / 56.5 | 64.4 / 57.9 |
| relative names, nothing cached | 7,229 / 5,752 | 2,134 / 1,717 | 946 / 772 | 29.7 / 27.6 | 32.4 / 28.7 |
| relative names, files cached | 3,380 / 2,472 | 1,033 / 792 | 2,429 / 1,873 | 52.6 / 28 | 58.8 / 29.4 |
| relative names, files and packages cached | 1,780 / 1,158 | 600 / 416 | 2,394 / 1,791 | 48.2 / 28.2 | 54.3 / 29.7 |
| relative names, results cached | 69 / 52 | 20 / 16 | 1,960 / 1,708 | 29.8 / 27.7 | 32.5 / 28.8 |
| package names, nothing cached | 47,353 / 34,502 | 14,675 / 10,240 | 2,211 / 1,538 | 36.3 / 32.6 | 39.4 / 33.3 |
| package names, files cached | 23,646 / 18,850 | 7,406 / 5,771 | 5,493 / 4,157 | 86.1 / 33.4 | 87.7 / 34.4 |
| package names, files and packages cached | 6,436 / 4,358 | 1,820 / 1,351 | 3,931 / 2,835 | 45.1 / 33.5 | 48.5 / 34.4 |
| package names, results cached | 55 / 47 | 20 / 16 | 2,529 / 1,842 | 36.3 / 32.7 | 38.8 / 33.4 |
| type references, nothing cached | 6,763 / 5,439 | 4,654 / 3,845 | 225 / 184 | 7.6 / 3.9 | 9.1 / 4.2 |
| type references, files cached | 4,724 / 3,782 | 3,094 / 2,736 | 488 / 399 | 16.4 / 4 | 18.9 / 4.4 |
| type references, files and packages cached | 2,323 / 2,080 | 1,284 / 1,478 | 441 / 402 | 9.6 / 3.8 | 10.5 / 4.5 |
| type references, results cached | 74 / 41 | 27 / 15 | 307 / 230 | 3.7 / 3.7 | 4.6 / 4 |

- With PGO, trained on half of nuxt's names and measured on the other half, and on mikro-orm (13,423 names) with and without PGO, Blood takes 0.59 to 0.97 of the time,
  0.70 to 1.00 of the instructions and 0.28 to 0.98 of the memory in all other rows.
- Slower: type references on 4 threads with files and packages cached, 1.08 to 1.17 of the time. These are 76 to 107 names in runs of 0.1 to 0.2 ms, and most of that is
  the start of the threads. A program that keeps its threads doesn't pay it.
- System calls for all names with nothing cached, on 1 thread, Rust / Blood: nuxt 100,174 / 69,316 (packages 78,847 / 48,537, relative 24,267 / 22,954, type references 229 / 180),
  mikro-orm 30,230 / 28,732. Only the 76 type references of mikro-orm need more, 99 / 105: `std.sys.Process.self_path` calls `readlink` 10 times when a program
  starts. Blood opens a `package.json` at once, where Go and Rust ask first if it is there. So it has more `open` calls that fail, and fewer calls in total.
- Listing all files of mikro-orm with `vfsmatch` takes 6.4 ms instead of 6.6 on one thread and 4.4 instead of 5.1 on several, and nuxt's 14,314 files 361 instead of 370 to 433 ms.

## Configs and the command line

- `tsoptions.get_parsed_command_line_of_config_file` reads a config, and `parse_command_line` and `parse_build_command_line` read arguments. A `ParsedCommandLine` has no field that is
  filled later, so threads can share it. The functions that go through all files (`file_paths`, `common_source_directory`, `parse_input_output_names`, `possible_matches`)
  return their result, and the caller keeps it. Go keeps it inside.
- Make one `ExtendedConfigCache` for all projects of a program and pass it to each call. Threads share it, no lock is held while a file is read, and the answers are those of
  Go without a cache in any order of the threads. It keeps the text it saw first, so take a new one when a config changed.
- An error is an `ast.FileDiagnostic` ("Loading a program"). For an error in another config the text is in `ParsedCommandLine.texts`, for the message with its lines.
- `tsoptions.Value` is Go's `any` for JSON: `.NilArray` is the nil slice, which `raw` shows as `[]`. A nested pattern such as `x.get(k) is .Some(.Object(map))` copies
  the map, so match in two steps.
- `core.CompilerOptions`, `BuildOptions`, `TypeAcquisition` and all option tables are generated from the TypeScript model of the options in `ts-ref/tools/scripts/tsc`,
  which Go's own tables come from.
- `outputpaths.Host` is a struct of values where Go has an interface. `for_each_emitted_file` takes `outputpaths.SourceFile`, which `program/emitter.blood` fills.
- Each config of a chain of `extends` takes 8 to 16 kB of stack. Go's stack grows. A thread with 512 MB reads a chain of 8,000, one with 8 MB between 500 and 1,000. So
  read configs on a thread with a large stack, as for parsing, and not in a task of the pool.
- `vfsmatch.read_directory` lists directories with up to 4 threads. More threads wait for each other in `open` on macOS. A folder with very many files doesn't hold up the others.

### Not the same as Go

- Go asks its cache for extended configs in the order of its threads, so with circles its errors depend on that order, and two threads in one circle can wait for each other
  forever. Here a config isn't kept if a circle leaves it, and one that is kept isn't used inside its own circle.
- Go panics in these cases:
  - A command line without a config is asked for its wildcard directories or its "include". Here it has none.
  - `[{"files": []}]` is the whole config, or broken JSON is read as such a list. Here it is an error without a place.
  - An enum option of the API has a value that isn't a number. Here it gets the default.
  - An "include" names the root, such as `/` or `../../..` in `/w`. Here its wildcard directory is `/`.
  - A list of globs without a match has a number that JSON can't write, such as `1e999`. Here error 18003 names no globs.
- Numbers without a name for an enum option of the API (`moduleDetection`, `moduleResolution`, `newLine`, `jsx`) become the default. Go keeps them.
- A number outside the range of an `int64`, or of an `int32` for an enum option of the API, becomes the nearest one that fits, as in Rust. In Go the result depends on the processor: arm64 gives the nearest
  one, too, but amd64 always the smallest one of the type. The comparison counts the two as the same.
- Where capitals don't count, a content mapper can have two `outputExtensions` that differ only in capitals, and neither may be written as its extension is. Go then takes a random one. Here it is
  the first in the order of their bytes.
- A file whose name ends in an extension of a content mapper that isn't UTF-8 isn't found. Go finds it, where a file can have such a name.
- Two content mappers are equal if one manifest has no `compilerOptions` and the other has an empty list.

### Numbers for configs

Medians of 6 runs that took turns, on an M-series Mac. "Nothing cached" is what a start of `tsc` does. "Files cached" keeps the cache of the file system, "configs" also the one of extended configs. Each
cell is Rust, then Blood. Instructions and memory are for the whole run, which repeats the filled states 3 to 100 times. The first two rows are the public repositories of
`bench/projects.json` with that name.

| Without PGO | ms, 1 thread, nothing cached | ms, 4 threads, nothing cached | ms, 1 thread, files cached | ms, 1 thread, configs too | M instructions, nothing cached | MB, 1 thread | MB, 4 threads |
| --- | --- | --- | --- | --- | --- | --- | --- |
| t3code-server, 312 configs | 121.8 / 84.9 | 70.3 / 63.7 | 54.1 / 39.0 | 53.7 / 38.8 | 2,415 / 2,163 | 43.1 / 25.4 | 54.1 / 52.3 |
| mui-docs, 67 configs | 93.2 / 52.2 | 47.6 / 39.2 | 61.8 / 27.6 | 61.2 / 27.2 | 2,055 / 1,241 | 48.4 / 29.5 | 43.8 / 35.3 |
| 1,500 packages that extend one config | 123.4 / 114.4 | 39.2 / 37.5 | 44.4 / 36.9 | 44.8 / 36.9 | 1,788 / 1,714 | 15.4 / 6.6 | 16.8 / 7.1 |
| 100 chains of 20 configs | 44.0 / 39.5 | 14.2 / 13.2 | 39.2 / 34.5 | 2.3 / 1.7 | 1,925 / 1,869 | 62.4 / 22.4 | 63.7 / 24.5 |
| one config over 20,000 files in 1,000 folders | 20.3 / 13.4 | 20.6 / 13.6 | 6.9 / 4.9 | 6.9 / 4.8 | 619 / 477 | 17.5 / 12.4 | 18.0 / 12.4 |
| 300 configs with all options | 14.7 / 10.4 | 4.2 / 3.0 | 14.7 / 10.4 | 14.7 / 10.4 | 1,210 / 1,002 | 44.3 / 3.6 | 45.5 / 4.2 |
| 10,000 names in "files" | 4.75 / 3.85 | 4.60 / 3.70 | 4.75 / 3.80 | 4.60 / 3.80 | 2,082 / 1,738 | 53.1 / 21.0 | 53.2 / 21.5 |
| 300 configs full of mistakes | 90.0 / 73.0 | 28.5 / 19.5 | 89.2 / 71.6 | 88.7 / 70.9 | 9,730 / 7,290 | 91.8 / 3.9 | 93.1 / 4.8 |

- 1,000 command lines take 8.2 / 2.3 ms on one thread and 2.2 / 0.6 ms on four.
- With PGO, trained on half of the inputs and measured on the others, Blood takes 0.26 to 0.96 of the time and 0.30 to 1.00 of the instructions of Rust with PGO. The memory is lower in all rows
  but one: with 4 threads and nothing cached, t3code-server needs 52 to 55 MB in both.
- Not in the table: Blood gives the memory of the cache back at the end, which takes 1.5 ms for 1,900 configs. The Rust version never does.
- System calls with nothing cached, on 1 thread, Rust / Blood: 100 chains 13,813 / 11,834, mui-docs 1,985 / 3,380. The second counts `opendir` as one call in Rust and as `open`
  and `close` in Blood. Both list the same directories.
- On macOS every second run that starts with nothing cached takes more instructions in the kernel, whichever program it is. So runs must take turns in pairs: old, old, new, new.
- The parser and the binder take the same instructions as before this part, and so does the resolver. Listing the sources of a project takes 0.88 of what it took.

## Loading a program

```blood
let host = program.CompilerHost.new(vfs.FS.cached(vfs.FS.with_bundled(vfs.FS.os()?)), vfs.BUNDLED_LIB_PATH, content_mapper_host)
let p = program.Program.new(program.Options { host: move host, config: std.sync.Shared.new(parsed), threads: 4 })
p.open({ o => ... })      // questions that need the config and the project references
p.release()
```

- Call `Program.new` on a thread with `program.STACK_BYTES`. It returns when all files are read, parsed, bound and resolved. Nothing in the program changes after that, so checkers can read it from any thread.
- **Two passes.** First the threads load files ahead, each into its own `Ast`. What comes of a file depends only on its name and on whether it is a library file. Then one thread goes through the tasks in
  the order of Go with `--singleThreaded` (`program/files_parser.blood`) and takes what is loaded or loads what is missing. All that depends on the order happens there: the depth of JavaScript in packages, casing, copies of a package,
  include reasons, and the failures of content mappers. So the result doesn't depend on the threads. The threads know a depth, too, but only to choose the JavaScript of packages that they load ahead: it may be too large, and then the
  second pass loads the file. With `traceResolution` nothing is loaded ahead, because a trace shows what is in a cache.
- A file is a `program.File`: `p.tree_of(file)` has its tree and `file.root` the node in it. Names and paths are numbers (`p.name_of(file.file)`, `p.path_key_of(file)`). `p.files` starts with the library files.
- `Program.open` gives an `OpenProgram` with the config and the project references at hand, and returns what the closure returns. A checker should open the program once for each thread and not for each question.
- What a name in a file leads to is in `p.resolutions_of(file)`, in the order of the imports. `get_resolved_module` searches there. Results are numbers of the resolver.
- **Library files** are the text constants in `bundled/generated.blood`. The alternative was a folder beside the program, as in Go's build with `noembed`. The constants need no system call and no copy: the `Ast` of a library file
  points into the program. The program stays one file, which grows by the 4 MB of the texts. `libs` in a scenario or `default_library_path` still reads a folder.
- Each thread has one `Ast` for bundled library files, which holds no source, and others for the rest. It starts small and gets room for all library files when the first large one comes, mostly `lib.dom.d.ts`. Room for all of them from the start
  cost every thread 8 MB in a process that loads a second program, because `calloc` clears memory that was used before.
- **Several programs.** `CompilerHost.share` gives another program the same file system, extended configs, `package.json` files and content mappers. Each program has its own `IdSpace`. Trees aren't shared between programs yet:
  add a cache of parsed files to `CompilerHost` with `--build` (3c) or the project system (4b), where Go has it.
- **An edit.** `Program.update(move p, path_key, host)` puts one new tree in the place of the old one if the file still asks for the same things, and loads everything again if not. It takes the old program, where Go keeps both. An editor needs
  thousands of versions, so the new `Ast` takes the ids of an old version.
- All errors outside a tree are `ast.FileDiagnostic`, which replaces 2b2's `tsoptions.Diagnostic`. It names its file where Go points to it. `Ast.file_diagnostic` makes one of a `Diagnostic` in a tree.
- The errors of loading (`p.program_diagnostics`, `include_diagnostics` and those of content mappers) are worked out once in `Program.new`. Go does it when somebody asks.

### For later parts

- `program.go` has more that belongs to later parts. Checker (2e2): the pool, `GetSemanticDiagnostics` and its neighbors,
  `applyContentMapperDiagnosticDirectives`, and the filter for `ReportsUnnecessary` in `filterAndSortDiagnostics`. Emit (3a, 3b): `Emit`, `GetDeclarationDiagnostics`, `HandleNoEmitOptions`.
- The lines about `@ts-ignore` and `@ts-expect-error` are ported (`Program.get_diagnostics_with_preceding_directives`), since errors about includes need them.
- A checker shares the trees as a `Forest` ("Threads and checkers"). `p.trees` has one `Ast` or more for each thread that loaded, and one more for each edited file.
- Files are bound already. `get_bind_diagnostics` only reads.
- For a file of a content mapper ask `info.is_content_mapped()`. The other questions are in `ast/contentmapper.blood`. `p.owner_path_of(file)` is the path that decides which project it belongs to, and `format_name_of(file)` the name that decides
  its module format.
- Clients of the API (4c) can resolve modules themselves, and their errors are Go's `ModuleResolutionError`. A program with such an error must load again after an edit, so `Program.update` then needs a check for it.
- There is no way to cancel yet (Go's `ctx`). The language server (4b) needs it in the loop of `Loader.next_request` and in `Assembly.run`.

### Not the same as Go

- Go loads with the order that its threads happen to have, unless `--singleThreaded` is on. Where that changes a result (which casing of a name comes first, which failures of a content mapper count, the order of traces), this is always the
  answer of `--singleThreaded`.
- `DuplicateSourceFiles` isn't kept. Go has it for the caches of the language server.
- A config that refers to itself through others is parsed again, as with Go's own host. The host of Go's language server returns the same object for it, and then leaves it out.
- If a file system has a known link twice, the faking file system for sources of referenced projects takes the one it found first. In Go the order of a map decides.

- Go adds an error about files outside `rootDir` when somebody first asks for the common directory, so it can appear only after an edit. Here it is there from the start if the options are checked.
- After an edit, a file of a content mapper asks its mapper again. If that fails, everything loads again, and the error is that of a full load.
- An editor gets the mappers of referenced projects through `use_source_of_project_reference`, which only Go's language server sets. `tsc` uses the mappers of the root config alone, and a file of another project with a mapper then gets an
  error, as in Go.

### Numbers for loading a program

One load in a new process with nothing cached is what a start of `tsc` does. "Again" loads the same program once more in the same process with the files and packages cached. Both programs stop after they have
loaded and bound all files. Medians of 2 or 3 runs that took turns in pairs, on an Apple M3 Pro. Each cell is Rust, then Blood. The first seven rows are the public repositories of `bench/projects.json` with that
name. The rest are `target/suite` and small projects that each repeat one kind of work.

| Without PGO | ms, 1 thread | ms, 4 threads | ms again, 1 thread | ms again, 4 threads | M instructions, 1 thread | MB, 1 thread | MB, 4 threads |
| --- | --- | --- | --- | --- | --- | --- | --- |
| lobehub | 2,721 / 2,260 | 906 / 697 | - | - | 35,205 / 31,657 | 1,265 / 1,166 | 1,302 / 1,121 |
| mui-docs | 797 / 732 | 267 / 240 | 621 / 546 | 210 / 172 | 10,246 / 9,985 | 283 / 248 | 328 / 254 |
| t3code-server | 444 / 327 | 134 / 99 | 420 / 284 | 125 / 89 | 6,253 / 5,251 | 366 / 320 | 410 / 321 |
| nuxt | 342 / 266 | 106 / 82 | 282 / 194 | 86 / 58 | 4,413 / 3,686 | 196 / 191 | 210 / 173 |
| typeorm | 252 / 208 | 100 / 79 | 194 / 146 | 77 / 51 | 3,355 / 2,943 | 116 / 102 | 126 / 103 |
| webpack | 202 / 157 | 60 / 45 | 186 / 141 | 54 / 40 | 2,700 / 2,406 | 157 / 136 | 165 / 139 |
| drizzle-orm | 116 / 95 | 37 / 30 | 98 / 73 | 30 / 23 | 1,496 / 1,316 | 69 / 61 | 76 / 63 |
| `Compiler` of the test suite | 25 / 18 | 13 / 6.98 | 25 / 17 | 13 / 7.03 | 382 / 318 | 31 / 28 | 33 / 29 |
| `Compiler-Unions` of the test suite | 23 / 17 | 8.84 / 6.52 | 23 / 16 | 8.41 / 6.5 | 351 / 293 | 29 / 26 | 31 / 27 |
| one small file with all libraries | 7.74 / 5.63 | 7.55 / 4.42 | 7.25 / 4.82 | 6.88 / 3.85 | 146 / 127 | 15 / 14 | 17 / 15 |
| one file without libraries | 0.3 / 0.17 | 0.32 / 0.16 | 0.05 / 0.03 | 0.08 / 0.03 | 21 / 19 | 4.8 / 3.94 | 5.31 / 4.03 |
| 3,000 files with 6 imports each | 118 / 89 | 38 / 29 | 110 / 83 | 34 / 27 | 1,644 / 1,349 | 66 / 56 | 76 / 59 |
| 3,000 almost empty files | 57 / 47 | 23 / 19 | 47 / 43 | 19 / 17 | 770 / 676 | 15 / 11 | 19 / 13 |
| 1,000 files, each imported by the one before | 24 / 20 | 23 / 21 | 21 / 18 | 20 / 18 | 349 / 314 | 16 / 13 | 17 / 13 |
| 1,000 JavaScript files in 200 packages | 53 / 45 | 24 / 20 | 40 / 30 | 16 / 9.9 | 730 / 655 | 26 / 22 | 28 / 24 |
| 500 TSX files | 12 / 9.6 | 5.21 / 4.2 | 11 / 8.67 | 4.29 / 3.19 | 197 / 166 | 12 / 9.27 | 14 / 10 |
| 60 referenced projects | 6.79 / 5.82 | 5.84 / 2.6 | 3.36 / 2.62 | 3.01 / 1.27 | 107 / 100 | 6.78 / 6.58 | 8.15 / 7.59 |
| one file with 100 type references | 3.9 / 3.52 | 3.17 / 2.81 | 2.97 / 1.47 | 2.3 / 0.8 | 72 / 67 | 5.61 / 4.75 | 6.69 / 5.22 |
| 100 files with 5 type references each | 2.38 / 1.89 | 1.72 / 1.31 | 1.82 / 1.51 | 1.06 / 0.75 | 51 / 45 | 5.91 / 4.89 | 7.56 / 5.38 |
| 300 files with 2 library references each | 7.1 / 5.77 | 3.64 / 2.78 | 5.64 / 4.71 | 2.89 / 2.25 | 115 / 100 | 8.53 / 6.88 | 10 / 7.8 |

- Blood takes 0.44 to 0.92 of the time of Rust for one load and 0.35 to 0.91 for the same again, and 0.82 to 0.97 of the instructions for one load. No row is slower. With PGO it is 0.44 to 0.99 and 0.35 to 0.92 of the
  time, and 0.81 to 1.00 of the instructions. The PGO builds of both are trained on six of the inputs.
- One row takes more instructions: a program of one file without libraries, loaded 300 times in one process on one thread with new caches each time, takes 1.11 times as many in 0.87 of the time. A single load of it takes 0.90.
- The peak of resident memory is 0.69 to 0.98 of that of Rust for one load. The footprint that macOS counts is lower, too, but for the 60 referenced projects on one thread, where it is 4.13 against 4.11 MB. Rust never frees
  a program, so after several loads the difference is larger.
- The one slow row of module resolution (type references, 4 threads, files and packages cached) is not slow inside a load. With 4 threads the two rows about type
  references take 0.35 and 0.71 of the time then, and 0.76 to 0.90 with nothing cached.
- System calls with nothing cached, on 1 thread, Rust / Blood: 3,000 almost empty files 18,186 / 12,304, `Compiler` 277 / 259.
- A new tree must ask for room for its source once, and for the largest amount first. `realloc` copies what a `Vec` could hold, not what it holds, and so a second request made 2 to 4 MB of memory dirty.
- Parser, binder, resolver and configs take the same time as before this part, and 0.99 to 1.01 of the instructions.

## Module specifiers

```blood
let data = o.module_specifier_data() // of an `OpenProgram`; keep it, and give it back with `program.release_module_specifier_data`
let importing = o.importing_file(file) // keep it for all imports of the file
std.sync.Shared.with(data, { d => o.with_module_specifier_host(d, { host =>
    modulespecifiers.get_module_specifiers_for_file(importing, o.imported_file(other), host, user, mode, false)
}) })
```

- **No trait for the host.** Go's `ModuleSpecifierGenerationHost` is always the program. Here the program fills `modulespecifiers.Host`, a struct of views, and what Go asks about a file is made once for each file: `ImportingFile` has its mode, the ending that
  its imports suggest and the first import that leads to each file, and `ImportedFile` its output and redirects. Go goes through all imports again for each path that it tries.
- **`NameCache`** keeps the name through `node_modules`, the name from `paths` and whether an `index` must stay, by the file and all else that the answer depends on. Threads share it behind a lock. It starts again after 65,536 names, since a language server can ask for names of files that don't exist yet. `Program.update` empties it, because another file on the
  disk can change an answer. A new step that goes in there needs each of its inputs in the `Question`.
- A relative name is made only if there is no better one. Nearly all `exports` are ruled out by their text (`Target.may_be_below`) before a path is made, since packages with thousands of them exist.
- `OpenProgram.package_names` and `ModuleSpecifierData.symlinks` are Go's `collectPackageNames` and `GetSymlinkCache`. Both are made at the first question, behind a lock.
- `autoImportSpecifierExcludeRegexes` run in the package `regex`, which Blood's author keeps, pinned in `package.blood`. `modulespecifiers/exclude_patterns.blood` first translates a pattern from Go's syntax (RE2), or refuses it where Go reports an error.
- The checker implements `CheckerShape` to find the names of ambient modules. The comparison has only a small one that can't follow an alias in the way the real one does, so compare this again when the node builder (2d2) asks for the names of modules.

### Not the same as Go

- Files below one linked folder can lead to several real folders. Which one counts depends on the order of a map in Go. Here it is the order of the files in the program: first all files with their imports, and then all files with their type references.
- Patterns that exclude names: more than about 30 groups inside each other, scripts that only Unicode 17 has, and patterns that expand to more than about 2 million steps are refused. The characters that are new in Unicode 17 count as unassigned, in scripts and in categories (`\p{L}`, `\p{Assigned}`), and have only one case, since the package `regex` knows Unicode 16. Go also refuses patterns whose tree is more than 1,000 levels deep.
  The answer is the same for names of any length, but each is first checked for bytes that aren't UTF-8. With `^app/` that is 12 ns for 20 characters and 21 ns for 2,000, where Go takes 24 ns. Only for names of more than about 4,000 characters Go is faster (24 ns for 20,000, here 128), and paths of files are shorter than that.
- Go stops with "mixed posix and windows paths" or "empty path" on some questions that no program asks. Here they have an answer that nothing checked.

### Numbers for module specifiers

Rust / Blood, the least of runs that took turns, on an M-series Mac, for one round over the list. "First time" makes all that is remembered anew, and "again" is the mean of four more rounds that share it. The memory is the peak of the
process with the loaded program. All of them are projects made for this, and none is a real one.

| Work | ms, 1 thread | ms, 4 threads | Million instructions | MB, 1 thread | MB, 4 threads | PGO: ms, 1 thread | PGO: ms, 4 threads | PGO: million instructions |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Packages of a monorepo, first time | 307 / 43 | 85 / 12 | 5,481 / 793 | 27 / 15 | 27 / 16 | 235 / 33 | 66 / 9.8 | 4,497 / 676 |
| Packages of a monorepo, again | 304 / 40 | 82 / 11 | 5,395 / 754 | 27 / 15 | 27 / 16 | 233 / 31 | 63 / 8.34 | 4,423 / 641 |
| An app, first time | 37 / 8.87 | 10 / 3.93 | 648 / 176 | 19 / 12 | 19 / 12 | 27 / 7.28 | 7.9 / 3.7 | 525 / 155 |
| An app, again | 36 / 8.37 | 10 / 3.53 | 641 / 169 | 19 / 12 | 19 / 12 | 27 / 6.74 | 7.47 / 3.4 | 518 / 148 |
| 1,000 `paths`, first time | 29 / 4.55 | 8.09 / 2.38 | 531 / 93 | 16 / 12 | 16 / 12 | 21 / 3.73 | 6.12 / 2.16 | 428 / 82 |
| 1,000 `paths`, again | 20 / 3.83 | 5.45 / 1.76 | 354 / 78 | 16 / 12 | 16 / 12 | 13 / 3.18 | 3.93 / 1.6 | 278 / 69 |
| Packages with many `exports`, first time | 347 / 31 | 93 / 8.97 | 6,764 / 635 | 18 / 12 | 18 / 12 | 265 / 26 | 71 / 7.07 | 5,528 / 554 |
| Packages with many `exports`, again | 4.08 / 0.68 | 1.03 / 0.46 | 75 / 16 | 18 / 12 | 18 / 12 | 2.46 / 0.7 | 0.81 / 0.34 | 59 / 15 |
| Deep folders, first time | 64 / 5.03 | 19 / 1.88 | 1,124 / 93 | 27 / 16 | 28 / 16 | 50 / 4.26 | 15 / 1.69 | 930 / 86 |
| Deep folders, again | 64 / 5.04 | 18 / 1.69 | 1,125 / 93 | 27 / 16 | 28 / 16 | 50 / 4.17 | 15 / 1.46 | 930 / 85 |

With many links between folders (150 packages that link to 30 others each) Rust takes 16 s and Blood 0.08 s, since Rust makes each path again for each link. The links between folders were measured
only as a part of "first time", and package names weren't measured.

## Tokens at a position, and types from syntax

- `astnav.Navigator` has the functions of Go's `astnav`. One thread has one, with what Go keeps on the source file: the tokens that it made and the parser for JSDoc. The new nodes go into `own`, which every function takes. It must always be the same
  `Ast`, with a range of ids of its own and `set_adopts(false)`. `Navigator.reset` belongs to an `own` that starts again.
- `Checker.parser` parses all JSDoc that the checker asks for. When the services (2e2) need a `Navigator`, let it use that parser: with a second one there are two copies of each comment, and of the text of its file.
- Go's nil for a start node or a container is the file.
- `PseudoChecker` gives a `Type`, which is a value and not an object. Its parts are in the lists of `PseudoChecker.parts`. Take `parts.mark()` before the first question and call `parts.reset_to(mark)` when the answer is used up. The type parameters of a signature are those of
  its node. `MaybeConstLocation` makes its two types when asked.
- `PseudoChecker.contexts` has the answers for the last ancestor, so that a deep tree isn't climbed for each of its nodes. Each public question starts without any, so the trees may change in between.
- `CouldAlreadyReferToUndefinedType` of a location that may be `const` is always false, since its regular type is a keyword other than `undefined`.
- Nothing in Go reads `exactOptionalPropertyTypes` of the pseudochecker, so `PseudoChecker.new` doesn't take it.
- `scanner.FileScanner` doesn't remember its file. Each call gets the tree and the `FileInfo`.

### Not the same as Go

- Go stops ("did not expect", "Cannot create token from reparsed node", "Token cache mismatch") at some positions in broken code and in JSDoc of JavaScript. Blood stops there, too. The comparison leaves them out: 3,113 questions in the test files.

### Numbers for tokens and types from syntax

Rust / Blood, the least of runs that took turns, on an M-series Mac, for one round over the list. The first three lists have files that nothing was tuned on; the large files are generated. "Tokens" asks for the token at and before each of many positions, "again" with the
tokens that the first round made. "Types" asks for the type of each declaration and signature. The memory is the peak of the process with the trees of the files.

| Work | ms, 1 thread | ms, 4 threads | Million instructions | MB, 1 thread | MB, 4 threads | PGO: ms, 1 thread | PGO: ms, 4 threads | PGO: million instructions |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Tokens, small tests | 690 / 281 | 186 / 77 | 13,605 / 5,353 | 27 / 21 | 29 / 23 | 586 / 251 | 157 / 69 | 11,832 / 4,776 |
| Tokens again, small tests | 685 / 278 | 183 / 75 | 13,556 / 5,321 | 32 / 21 | 34 / 24 | 578 / 247 | 155 / 68 | 11,766 / 4,744 |
| Tokens, tests with much code | 434 / 182 | 121 / 51 | 8,382 / 3,473 | 42 / 28 | 45 / 29 | 370 / 160 | 104 / 45 | 7,301 / 3,111 |
| Tokens again, tests with much code | 433 / 179 | 120 / 50 | 8,335 / 3,447 | 68 / 28 | 71 / 30 | 368 / 158 | 103 / 44 | 7,256 / 3,085 |
| Tokens, library files | 195 / 91 | 54 / 27 | 4,185 / 1,927 | 11 / 12 | 13 / 12 | 176 / 86 | 48 / 25 | 3,843 / 1,815 |
| Tokens again, library files | 193 / 90 | 53 / 26 | 4,164 / 1,899 | 11 / 12 | 13 / 12 | 174 / 84 | 47 / 24 | 3,823 / 1,787 |
| Tokens, large files | 64 / 18 | 25 / 5.13 | 756 / 259 | 145 / 128 | 148 / 128 | 496 / 17 | 205 / 4.86 | 7,638 / 230 |
| Tokens again, large files | 62 / 16 | 24 / 4.46 | 716 / 236 | 146 / 128 | 149 / 129 | 488 / 15 | 203 / 4.17 | 7,601 / 208 |
| Types, small tests | 0.59 / 0.23 | 0.21 / 0.08 | 8.73 / 5.01 | 20 / 17 | 23 / 18 | 0.55 / 0.2 | 0.19 / 0.07 | 7.92 / 4.24 |
| Types, tests with much code | 0.7 / 0.43 | 0.34 / 0.2 | 9.23 / 8.5 | 29 / 25 | 31 / 26 | 0.58 / 0.35 | 0.29 / 0.17 | 7.94 / 6.91 |
| Types, library files | 0.13 / 0.06 | 0.09 / 0.05 | 2.07 / 1.68 | 12 / 9 | 15 / 10 | 0.12 / 0.05 | 0.08 / 0.04 | 1.78 / 1.4 |
| Types, large files | 9.71 / 5.87 | 4.37 / 2.41 | 103 / 93 | 187 / 154 | 198 / 154 | 7.88 / 4.85 | 3.44 / 1.81 | 88 / 75 |

- Tokens in library files take 1 MB more than in Rust with one thread, because `own` gets a copy of the text of each file whose JSDoc is asked for.
- The PGO build of Rust is slow on tokens in large files (490 ms, and 62 ms without PGO). This is one program of Rust's compiler that turned out badly, so compare those rows with the plain build.

## Content mappers

- `contentmapper.Host` runs the mappers of a process and is shared by threads. `share` gives another handle, and the last one that is released closes the host. It starts no thread and no process until a file needs a mapper. Make one for each
  process if `runExternalCode` is on, and pass it to `CompilerHost.new`. The program makes the projects and closes them.
- `spanmap` is Go's package. `jsonrpc` and `ipc` have what the host uses. Requests from the other side, notifications and named pipes come with the API (4c).
- One thread for each mapper process (`run_process`) owns its output, its standard error and its process id. It waits in one `poll` for all of them and for a pipe that wakes it. Only this thread kills and reaps the child, once,
  so no other process can get the signal.
- Nothing writes to a mapper with a call that waits. The thread that asks writes what the pipe takes, and tries again in steps of at most 20 ms, so it sees when its call is over.
- At the end the host closes the input of the mapper, kills it, reaps it and reads the rest of its standard error for at most 1 second (Go's `WaitDelay`). A process that the mapper started can't delay it, and isn't killed, as in Go.
- `spawn` makes the pipes "close on exec" while it holds `std.sys.WatchedSpawn`, so no other child gets them. `posix_spawnp` returns its error and doesn't set `errno`. If the result is thrown away, a failed start looks like process 0, and
  `kill(0)` reaches the whole process group. Asserts guard against that.
- A mapper is its place in `ProjectSpec.mappers`, where Go passes an address. Errors are the enum `contentmapper.Error`: `message()` gives Go's text and the `as_*` functions stand for `errors.As`.
- `json.explain` finds the text of Go's JSON errors. It runs only after the fast reader refused a text.

### Not the same as Go

- Limits of time that Go doesn't have: 600 seconds for `openProject` and `transform`, 10 seconds for `closeProject`. After that the call fails and the mapper is stopped. `initialize` has Go's 5 seconds.
- Limits of size that Go doesn't have: 16 MB of answers that wait for a mapper that asks and never reads, 1 MB for a line of a header or of standard error, 2 GB for a message. In Go a larger `Content-Length` ends the program.
- `Host.close` ends at once. In Go it waits until a mapper has read all that threads are writing to it, which can take forever.
- A mapper that ends before it answers `initialize` always gives "exited with code N". In Go chance decides between that and a closed connection, and with a logger the code is never known.
- A mapper that answers `initialize` with something that is no message always gives the error of the reader. In Go one goroutine then kills the mapper while another asks for its exit code, so now and then the error is
  "exited with code -1". Where an answer differs, the comparison asks Go up to 40 times more and wants Blood's answer once in full.
- The locale must be the text of Go's `Locale.String()`. Nothing here makes that text yet: `zh-cn` goes out as it is, and Go sends `zh-CN`. The command line (3c) needs it.
- A diagnostic of a mapper may have an empty text. Go panics when it writes one.
- The same mapper twice in one spec counts as two. In Go one reference to its process is never given back.
- In the log, `error.data` keeps its numbers and the order of its members.
- Paths and environment entries that aren't UTF-8 can't be passed. glibc before 2.29 can't start a child in another directory with `posix_spawn`.
- Ctrl+C isn't handled here. Go's handler belongs to the command line.

### Numbers for content mappers

A file through a mapper that answers at once, Rust / Blood. Medians of 7 runs that took turns, on an M-series Mac. The memory is that of the host without the mapper.

| Text | µs per file, 1 thread | µs, 4 threads | Instructions per file, 1 thread | MB, 1 thread | MB, 4 threads |
| --- | --- | --- | --- | --- | --- |
| 200 bytes | 14.0 / 13.0 | 6.0 / 4.5 | 127,000 / 76,000 | 8.0 / 3.1 | 8.2 / 3.7 |
| 20 kB | 70 / 54 | 42 / 20 | 1.39 M / 0.65 M | 4.1 / 3.3 | 4.4 / 4.0 |
| 1 MB | 2,580 / 2,160 | 1,750 / 820 | 63.2 M / 28.3 M | 8.2 / 7.5 | 19.9 / 16.1 |

- Large requests are written by the threads that ask. When the thread of the process did it, it couldn't feed the mapper while it checked the last answer.
- `json.skip_unique_value` checks the syntax and looks for names that are there twice in one go. That saves about 20% of the instructions.
- Without gain: to read or write again some times before the next `poll`.

## Checker

The namespace `checker` has Go's `checker` package. Part 2d1 ported what the types and symbols of a program need, with expressions only as far as an initializer or a `typeof` leads to them. `stubs_later.blood` has one function for each Go function that is missing and that the
ported code calls. It stops the program with `unported("goName")`: never let one return a value, since the comparison leaves out exactly the questions that stop.

### Types

- **A type is a run of words.** All types, lists, mappers, aliases, signatures and index infos of a checker are in one vector, `Checker.words`. An id is the place of the first word, so a type that was made first has the smaller id, as in Go. The fields that several kinds share are at
  the same place in all of them (`types.blood`), and a kind takes only the words that it needs. 0 is Go's nil.
- **A list** (`Types`, `Symbols`, `Signatures`, `IndexInfos`) is a place and a count, and a part of a list is a list too. A record stores only the place, because the word before the first item has the count. Lists that Go shares are shared, so never write to a list after it is made.
- **What the checker knows about a symbol that it made itself** is in words beside the symbol in its `Ast` (`links.blood`). For a symbol of a file it is in the same words behind a `core.IdMap`. What it knows about a node is in an `IdMap` or a `LinkStore`.
- Write all fields of a new record through one slice: `take_record`, `head_to_fill` or `new_shared_data_symbol`. One slice has one bounds check, and a call for each field costs two or three times as much. Blood refuses to lend `c` for the slice and to read `c.field` in the same call, so read the field into a local first.
- **Lists that are being made are on `c.scratch`** (`type_stack.blood`). Remember its length, push, make the list and cut the stack back. A `Vec` for each short list cost up to 10%. `type_reference_of_stack`, `union_of_stack` and `intersection_of_stack` look first whether the type is there, so a known one takes no memory.
- **`c.cache`** is the one table for all maps of Go that find a type by what it was made from. A key has 128 bits, and its first word says which map it belongs to. A type reference saves itself under `CacheKey.of(.Instantiation, target).with_words(type arguments)`. All functions that make references must agree on that.
- `boolean` and enums are unions with a second flag. "Is a plain union" is `flags == TypeFlags.Union`.

### Names and members

Most of the time goes into finding things again, so several answers are remembered. None of them is in Go, and each has a rule that keeps it right:

- `remembered_names.blood` keeps what a name of a type or a namespace means at the top of a file. It holds because tables and globals don't change after `Checker.new`. A statement that declares types inside itself has a filter of their names, and namespaces, enums and JavaScript go the long way.
- `resolved_names` keeps the symbol of the last type names, by their identifier, and whether it is the target of an alias. Who wants the alias itself (`dont_resolve_alias`) gets no target. **The symbol of a type reference isn't always in `resolved_symbols`.** Where Go uses `getResolvedSymbolOrNil` on a type node (checker.go:3098 and 17703), call `resolved_symbol_of_type_node` after the type of the node is known. For an expression (checker.go:10248, services.go:829) `resolved_symbol` is right.
- A small table has a filter of its names in the word where a large one has its index (`ast.NameFilter`), and `table_surely_lacks` answers from it. String literal types keep the hash of their text, and `name_at` the hashes of the last names.
- All instantiations of a class or an interface share one table that gives each name its number (`member_layouts.blood`), and the symbol of a member is made when somebody asks for it. A symbol without data of its own is a copy of the declared one: a later change to the original doesn't reach it.
- The properties of an intersection whose constituents have all their members are found in one pass (`synthetic_properties.blood`). If a constituent is still being resolved, Go's answer depends on how far it is. So a type has `IS_UNFINISHED` while its members are being resolved, and an anonymous type until its signatures are in. An intersection that kept a property or a list of properties in that time keeps the flag. For both, the slow way of Go answers.
- `recent_unions` finds a union by the types that it was made from, before they are sorted.
- A walk over `export *` is kept with the modules that it met (`visited_modules.blood`), if its result depends on nothing else. The comment there has the conditions. Without this a chain of N modules costs N² copies of symbols, as in Go. With it the chain still looks at N² modules, at about 3 ns each.
- A file with more than 16 imports has a map from each specifier to what it resolves to (`find_resolution`), because the program only has a list. `modules_of_specifiers` keeps the module of an import or export declaration that was found without an error, because each of its names asks for it.
- `get_symbol_flags_ex` walks a chain of aliases without a set: one alias waits for the walk to come back to it, and after twice as many steps a later one.
- An inherited member remembers its place in the layout of the base type (`MemberOrigin`), so that it is found there without its name.
- An intersection of at most four plain objects has no table for a property that only one of them has (`find_only_property`), and a union has none for a name that it lacks.
- Two different literals or unique symbols have no intersection, so `get_intersections_of_two` skips such pairs of two unions. Go makes `never` for each and drops it.
- Object flag bits 30 and 31 (`IS_UNFINISHED`, `IS_MARKED`) and node flag bit 30 (`InConstrainingType`) are ours. The comparison masks them. If Go gets a flag there, move ours.
- A type parameter that a mapper only looks up goes on no stack (`instantiate_type_parameter`), and a bit says whether Go would count it.

### Not the same as Go

- When all other rules for the order of two symbols fail, Go compares the numbers that it gave them. Go's binder numbers a class with private names early. Here it is the order in which the symbols were made. The Go program of the comparison numbers symbols in that order too.
- Deferred diagnostics are data and not callbacks (`DeferredDiagnostic`). Yield expressions are collected before they are visited.
- Upper and lower case come from tables of Go's Unicode version (15.1), since Blood's library has a newer one.
- The same error found twice at one place is kept once.
- Call `c.suggest_import_extensions(p)` before you sort or print the errors of a checker: Go adds these at the end of a file.
- Copied from Go though it looks wrong: `resolveAliasWithDeprecationCheck` can loop forever if a target has no declarations, `module.exports` starts a type resolution that never ends, a circular `accessor` property is reported at a setter that may not exist, and an entry for a type alias is saved under a key that nobody looks up.

### For parts 2d2 and 2e

- `is_type_related_to` has only Go's simple rules and its identity test. 2d2 must add the look at known relation results, the reliability flags and the error reporter. `recent_unions` leaves out subtype reduction.
- `instantiate_type_with_single_generic_call_signature` and `get_narrowed_type_of_contextual_parameter` stop where the inference context starts.
- `KEY_TYPE` and `SYNTHETIC_ORIGIN` of mapped symbols are in an extra record of 5 words. Spread types and the services (checker.go:13863 and 13893, flow.go:2178, services.go:448) need them for other symbols.
- `get_exports_of_module` returns the table of the file itself if there is no `export *`. Never write to a table that a function returned.
- The comparison has never run these, because Go needs a missing function first: the choice of message in `implicit_any.blood`, widening with a context in `widening.blood`, suggestions of exported names, and in `declared_before_use.blood` decorators, functions that are called at once, static blocks and `this.x`. They were only read. Compare them as soon as `typeToString`, `symbolToString` and `checkObjectLiteral` are there.
- When the text of an error in a content-mapped file has source text in it, `Ast.show_original_names` must run on it as Go's `displayMessageArgs` does.
- `FileDiagnostic` has no `skipped_on_no_emit` and `Resolution` no `IsCustomResolution` yet.
- These functions of Go had no caller and have no stub: `resolveExternalModuleTypeByLiteral`, `getExternalModuleFileFromDeclaration`, `GetAmbientModules`, `ResolveAlias`, `GetTypeAliasTypeParameters`, `getNonDistributedConditionalType`, `parseBigIntLiteralType`, `isUnitLikeType`, `extractUnitType`,
  `getBaseTypeOfLiteralTypeForComparison`, `everyContainedType`, `getSuggestedTypeForNonexistentStringLiteralType`, `isUniformUnionType`, `getNormalizedType`, `removeDefinitelyFalsyTypes`, `getRegularTypeOfObjectLiteral`, `getRestOrAnyTypeAtPosition`, `getNonArrayRestType`, `isInstantiatedGenericParameter`,
  `getContextFreeTypeOfExpression` and `checkNonNullNonVoidType`.
- A checker needs `checker.OWN_IDS` ids for the symbols, tables and nodes that it makes, and one that needs more stops with a trap. All checkers of a program use the same range of the `IdSpace`, because none sees what another one made. When the program starts its checkers (2e2), give that range all ids that the files leave. If checkers ever share symbols (2f), each needs its own.
- `FIRST_WORDS` and `FIRST_OWN_WORDS` reserve 80 MB of addresses. A page costs memory only once it is written, and no list has to move while it grows.

### Why types are words

A stand-in checker did the same work with each layout: 1.2 million types of the mix that the test suite makes, and then reads of their fields.

| Layout of the types | ps for each read | Million instructions | MB |
| --- | --- | --- | --- |
| Words, as above | 1,157 | 3,171 | 6.6 |
| One record for all kinds | 1,187 | 3,235 | 9.0 |
| A vector for each field | 1,395 | 3,803 | 9.0 |

Links beside the symbols that a checker makes took 1,012 ps, 565 million instructions and 5.7 MB. A `LinkStore` for all symbols took 2,460 to 2,960 ps, 1,551 million instructions and 6.2 MB.

### Numbers for the checker

Rust / Blood, the least of runs that took turns, on an M-series Mac, for one round. A round makes a new checker for each program and asks it for the types of all symbols, declarations and type nodes, and for the members, signatures and constraints of those types, without the questions that need a later part. The memory is the peak of
the process with the trees of all programs. Nothing was tuned on these inputs, except for the first library row.

| Work | ms, 1 thread | ms, 4 threads | Million instructions | MB, 1 thread | MB, 4 threads | PGO: ms, 1 thread | PGO: ms, 4 threads | PGO: million instructions |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| New checkers, 391 tests, kept apart | 47 / 23 | 14 / 6.71 | 408 / 270 | 2,579 / 2,377 | 2,581 / 2,379 | 41 / 22 | 13 / 6.46 | 373 / 251 |
| New checkers, library files, kept apart | 0.06 / 0.05 | 0.06 / 0.05 | 0.92 / 0.87 | 13 / 11 | 14 / 13 | 0.05 / 0.04 | 0.05 / 0.05 | 0.84 / 0.80 |
| New checkers, random modules | 6.62 / 3.77 | 2.04 / 1.04 | 85 / 65 | 460 / 418 | 462 / 420 | 5.45 / 3.59 | 1.76 / 0.99 | 78 / 61 |
| All questions, 196 tests, kept apart | 242 / 169 | 151 / 106 | 4,045 / 3,504 | 1,323 / 1,235 | 1,327 / 1,241 | 183 / 146 | 112 / 91 | 3,525 / 3,105 |
| All questions, 391 tests, kept apart | 278 / 201 | 86 / 64 | 4,093 / 3,536 | 2,593 / 2,392 | 2,599 / 2,397 | 222 / 173 | 70 / 57 | 3,650 / 3,208 |
| All questions, library files | 9.47 / 7.40 | 8.06 / 5.94 | 146 / 125 | 25 / 21 | 29 / 26 | 7.17 / 6.70 | 6.02 / 5.39 | 120 / 114 |
| All questions, library files, kept apart | 4.63 / 3.78 | 4.41 / 3.00 | 71 / 63 | 16 / 14 | 20 / 17 | 3.52 / 3.40 | 3.31 / 2.67 | 59 / 58 |
| All questions, mapped types | 11 / 7.85 | 4.40 / 2.89 | 199 / 165 | 32 / 30 | 35 / 34 | 8.58 / 7.26 | 3.31 / 2.61 | 174 / 155 |
| All questions, large unions | 15 / 12 | 4.71 / 3.49 | 261 / 233 | 39 / 33 | 42 / 37 | 12 / 11 | 3.66 / 3.16 | 226 / 211 |
| All questions, deep instantiations | 4.28 / 3.31 | 1.73 / 1.35 | 72 / 64 | 24 / 22 | 28 / 26 | 3.10 / 2.96 | 1.29 / 1.19 | 62 / 60 |
| All questions, plain code | 12 / 9.09 | 4.19 / 3.28 | 186 / 157 | 41 / 37 | 45 / 43 | 9.06 / 8.09 | 3.22 / 2.93 | 156 / 145 |
| All questions, random programs | 82 / 64 | 24 / 18 | 1,124 / 1,018 | 419 / 381 | 425 / 386 | 67 / 57 | 19 / 16 | 1,004 / 906 |
| All questions, random modules | 46 / 30 | 12 / 8.19 | 699 / 548 | 462 / 419 | 465 / 423 | 35 / 26 | 9.56 / 6.96 | 612 / 488 |

- Rust makes up to 0.3% fewer types than Go in some of these programs, and Blood as many as Go.
- Blood wins every row of time and instructions, also of the sets that are not in the table and against `--fast` of Rust. The closest are library files with PGO: 0.96 of the time and 0.98 of the instructions on one thread for those kept apart, and 0.99 of the instructions on four threads for the first row.
- The PGO builds of both are trained on other sets, except for that first library row, and on loading them. A whole process of the benchmark also loads the programs and lists the questions, and with PGO it takes up to 1.18 times the instructions of Rust. The list makes the difference, and only the benchmark has it: without questions the process takes 0.91 to 0.93 of the
  instructions and 0.80 to 0.82 of the cycles.

## Speed

- Compare with `blood build oracle.binder.main --release --lto full` and `cargo build --release --example binder_oracle -p tsrs_binder`.
- For PGO build with `--pgo generate=DIR`, run it, merge with `xcrun llvm-profdata merge`, and build with `--pgo use=FILE`. Blood 0.0.30 writes the
  format of Apple's `llvm-profdata`; the Rust toolchain needs that of LLVM 23.
- A small function that is called for each node pays for its frame and its checks. What helped: `@inline(always)` on accessors, `@cold` on the rare
  branch, one slice for several words of a node, and `@overflow(wrap)` where a bounds check follows anyway.
- A new version of Blood can choose other functions to put inline. With 0.0.29, `MappingsDecoder.decode_long` and `Parser.with_jsdoc` were no longer inline, and that cost 7% to 9% and 0.8% until each said so itself. Compare the
  functions of two builds with `--symbols` to find such a case.
- After a move to a new version, compare the files of the programs first, because the same file needs no measuring. 0.0.30 makes the same files as 0.0.29 for 11 of the 12 release programs in `oracle/`, and for 10 of the 11 with PGO from the same profiles (`oracle.contentmapper` has
  none). The other one is `oracle.modulespecifiers`. In its release build only the function `answer` differs, which reads the questions and isn't part of the port. Its instructions, over whole runs with five rounds, stayed within 0.5% with and without PGO. So the numbers from 0.0.29 were not measured again.
- Several `push` in a row to a list in a field each wait for the length that the one before stored. `sourcemap.Generator` collects the characters of a mapping in a number and pushes them together, which takes 28%
  less time on a file with one line.
- A large value that is stored and read back at once, such as an `Option` that a function returns and the caller takes apart, can cost a wrong guess of the processor each time. `evaluate` of plain expressions took a third more
  time with 0.0.28 in one of twelve builds that differed only in unused code. With 0.0.29 all twelve took the same time. `xcrun xctrace` shows it with the template "CPU Counters" in the mode `discarded_sampling`, as
  `discarded_memory`.
- A `match` on the kind before other branches helps the processor to predict those. The generated `for_each_child` has one arm for the kinds with the
  same children, and a walk over a shared tree takes 35% less time with it than with a loop over a table of slots.
- A program that parses many times in one process gets used memory back from the allocator, which then has to clear all that `Ast.reserve` asks for. The repeated rounds
  of `oracle.binder` pay for that and a normal run does not, so compare whole runs with one round too. A language server that parses one file again must
  reserve for that file only.
- A loop that keeps the count and the slices of a table in locals and has no call in it takes a fraction of the time of one call for each entry (`Ast.add_new_entries`). Measure cycles there and not only instructions: one form of that loop had fewer instructions and took 20% more time.
- One look at each symbol of a large table of a file costs more than everything else that is done with the table, because those symbols are far apart and not in the processor's cache. `add_new_locals` needs no look, and a new checker takes 36% less time. Few instructions per cycle (below 3) point to such a place.
- A function whose usual answer is known or trivial should be a small one that calls the large one. In the PGO build everything else is put inline into it, and then each call saves and restores all registers (`get_type_from_type_node`).
- A table that is an argument, such as the one of `climb`, is copied to the stack if the function goes inline into a large one. Keep such a `climb` in a function of its own with `@inline(never)`.
- The first round of a program costs more than the next ones. Compare several rounds with two rounds, and not with one.
- `load` with one round is what a user gets: each thread reads its files into its tree. All other modes read the files first and keep them,
  so the text is in memory twice.

## Limits of Blood 0.0.30

- A view of a field of `mut p` can be used only until something writes that field, also if another method does it. A loop that reads the field again after such a write must go over indexes.
- A function with `@inline` can call its callback in one place only, and `@overflow(wrap)` on it must match the caller. `for_each_child` is
  therefore no `@inline` function.
- The length of an array must be written as a number, in the type and in `[x; n]`.
- A type that goes into `std.sync.Shared` must not say `linear struct`, even if it is linear by its fields.
- A function with a generic result `R` can lend what is inside a `std.sync.Mutex` to the closure of its caller only with the bound `R: std.Storable`. The lock is held while the closure runs, so for longer work take a
  `Shared` out and lend that.
- A function with a generic result `R` also needs `R: std.Storable` if it calls the closure of its caller inside two nested closures, as `Program.open` does. One closure, or a result that isn't generic, needs no bound.
- A `?` or `fail` in a closure for `std.sync.Mutex.with` leaves the function around it, and the lock is released. `std.sync.Shared.with` has no `fails`: write `Shared.with(.., { h => try h.f() })?`.
- There is no lock for many readers and no cell that is written once. A thread that reads shared things often keeps its own handles, as `ResultReader` does.
- `std.hash.wyhash` reads 8 bytes in each step. `core.hash_bytes` reads 48 in three lanes and takes half the time on a path.
- A struct with a slice field, such as `[u8]` or `view [u8]`, can't be passed as `mut` to a function value, a closure or a method of a trait ("Where the shape differs from Go"). A plain function takes it with a `[u8]`. With a `view [u8]` it can write the other fields, but a read of the view is refused.
- A loop that goes down in a `std.json.DocNode` with `if node.get(key) is .Some(child) { node = child }` is refused if `key` is a text that gets its value in the loop, such as the variable of a `for` or a `let` in the body. Write `node.get(keys[i])`. A helper can return a node from any depth below its argument.
- `std.sys.spawn_io` gives no descriptors, so a thread can't wait for the output of a child and for a pipe of its own at the same time. `contentmapper/process.blood` calls `std.sys.ProcSys` for that reason.
- `let x = if c { a.big } else { b.big }` and a `match` whose arms are lists copy the whole list, also deep in a tree, and so does such an `if` as an argument. Give `x` the type of a view, return a view from a function
  (`made_by` in `program/files_parser.blood`), or index inside each arm. Find such copies with `blood profile NAMESPACE.main --release --alloc -- ARGS`.
- `g(y).big`, where `g` returns a view of a struct, copies `big` with all that is in it if the receiver or an argument of `g` is a local variable, a `bool` or a value made in the call. That goes for `f(g(y).list)`,
  `for x in g(y).list` and `let x = g(y).list`, and for a struct such as `core.CompilerOptions` too. Give the `let` a type, `let x: view T = g(y).big`, or give the view a name first: `let v: view T = g(y)`, then `f(v.big)`. The
  loader copied all compiler options for each name that it resolved.
- A closure in a `let` can't capture anything. Write a function, or pass the closure straight into the call.
- A constant of type `str` or `[u8]` is static, and so is a `Vec<u8>` made with `std.bytes.of_str` up to about 1 MB. A long `b"..."` that becomes a `Vec<u8>` compiles in quadratic time.
- Some views pass `blood check` and fail in `blood build`, such as a struct with a `view [u8]` field that a generic function passes on as `mut`. Build once before you go on.
- A name has at most 128 bytes, so the names of long diagnostics are cut and end in their code.
- The namespace `compiler`, and all below it, belongs to Blood: a file in it can't use the private fields of its own types.

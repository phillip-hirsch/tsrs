// Rust side of the binder oracle; mirror of tools/oracle/binder/main.go, which describes the format.
//
//   binder_oracle dump FILE [FLAGS]    print the binder dump of FILE
//   binder_oracle hash < list          print "hash path" for every "path[\tFLAGS]" line of stdin
//   binder_oracle parse|both|load|bind|visit|climb|containers|resolve [ROUNDS] [THREADS] < list
//                                      time parsing the files, parsing and binding them, reading them too, only binding
//                                      them, visiting all nodes, the ancestors of all identifiers too, asking for the
//                                      file and the containers of all identifiers, or resolving all identifiers

// Same allocator as the tsrs binary, so the timings measure what tsrs does.
#[global_allocator]
static GLOBAL: mimalloc_safe::MiMalloc = mimalloc_safe::MiMalloc;

use rustc_hash::FxHashMap;
use std::fmt::Write as _;
use std::io::{BufRead, Write as _};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Barrier, Mutex};
use std::time::Instant;

use tsrs_ast::{
    self as ast, FlowFlags, FlowList, FlowNode, Kind, Node, SourceFile, SourceFileParseOptions,
    Symbol, SymbolFlags, SymbolTable,
};
use tsrs_binder::{
    NameNotFoundMessage, NameResolver, ReferenceResolver, ReferenceResolverHooks,
    new_reference_resolver,
};
use tsrs_core::tspath::Path;
use tsrs_core::{CompilerOptions, P, ScriptTarget, Tristate};
use tsrs_diagnostics as diagnostics;

const VALUE: SymbolFlags =
    SymbolFlags::Value.union(SymbolFlags::ExportValue).union(SymbolFlags::Alias);

struct Dumper {
    file: P<SourceFile>,
    sb: String,
    flows: Vec<P<FlowNode>>,
    flow_ids: FxHashMap<P<FlowNode>, usize>,
    symbols: Vec<P<Symbol>>,
    sym_ids: FxHashMap<P<Symbol>, usize>,
    name_ids: FxHashMap<String, usize>,
}

/// The options that make the resolver ask the most questions.
fn options() -> P<CompilerOptions> {
    P::new(CompilerOptions {
        target: ScriptTarget::ES2015,
        isolated_modules: Tristate::True,
        ..Default::default()
    })
}

fn globals(file: P<Node>) -> Option<P<SymbolTable>> {
    if ast::is_global_source_file(file) { file.locals() } else { None }
}

impl Dumper {
    fn names(file: P<Node>) -> NameResolver<Dumper> {
        NameResolver {
            require_symbol: Some(Symbol::new(SymbolFlags::Property, "require")),
            error: Some(|d, _, message, args| {
                let _ = write!(d.sb, " E{}", message.code());
                for arg in args {
                    d.sb.push(',');
                    d.escape(&arg.to_string());
                }
                ast::new_diagnostic(None, tsrs_core::new_text_range(0, 0), message, args)
            }),
            symbol_referenced: Some(|d, symbol, _| {
                d.sb.push_str(" U");
                d.symbol_ref(Some(symbol));
            }),
            on_property_with_invalid_initializer: Some(|d, _, _, declaration, result| {
                d.sb.push_str(" I");
                d.node_ref(Some(declaration));
                result.is_none()
            }),
            on_failed_to_resolve_symbol: Some(|d, _, _, _, _| d.sb.push_str(" F")),
            on_successfully_resolved_symbol: Some(
                |d, _, _, _, last_location, associated_declaration, within_deferred_context| {
                    d.sb.push_str(" O");
                    d.node_ref(last_location);
                    d.sb.push(',');
                    d.node_ref(associated_declaration);
                    if within_deferred_context {
                        d.sb.push_str(",D");
                    }
                },
            ),
            ..NameResolver::new(options(), globals(file))
        }
    }

    fn resolve(
        &mut self,
        n: P<Node>,
        names: &NameResolver<Dumper>,
        references: &ReferenceResolver<Dumper>,
    ) {
        let message = Some(NameNotFoundMessage::Message(&diagnostics::CANNOT_FIND_NAME_0));
        for meaning in [VALUE, SymbolFlags::Type, SymbolFlags::Namespace] {
            let result = names.resolve(self, Some(n), n.text(), meaning, message, true, false);
            self.sb.push_str(" ?");
            self.symbol_ref(result);
        }
        self.sb.push_str(" c=");
        let container = references.get_referenced_export_container(self, n, false);
        self.node_ref(container);
        self.sb.push(',');
        let container = references.get_referenced_export_container(self, n, true);
        self.node_ref(container);
        self.sb.push_str(" i=");
        let import = references.get_referenced_import_declaration(self, n);
        self.node_ref(import);
        self.sb.push_str(" v=");
        let value = references.get_referenced_value_declaration(self, n);
        self.node_ref(value);
        for declaration in references.get_referenced_value_declarations(self, n) {
            self.sb.push(',');
            self.node_ref(Some(declaration));
        }
    }

    fn escape(&mut self, s: &str) {
        for &b in s.as_bytes() {
            if (0x20..0x7f).contains(&b) && b != b'\\' && b != b' ' {
                self.sb.push(b as char);
            } else {
                let _ = write!(self.sb, "\\x{b:02x}");
            }
        }
    }

    fn name_id(&mut self, id: &str) {
        let next = self.name_ids.len() + 1;
        let n = *self.name_ids.entry(id.to_string()).or_insert(next);
        let _ = write!(self.sb, "{n}");
    }

    fn name(&mut self, s: &str) {
        let Some(rest) = s.strip_prefix(ast::INTERNAL_SYMBOL_NAME_PREFIX) else {
            return self.escape(s);
        };
        self.sb.push_str("@@");
        if let Some((id, name)) = rest.strip_prefix('#').and_then(|rest| rest.split_once('@')) {
            self.sb.push('#');
            self.name_id(&format!("#{id}"));
            self.sb.push('@');
            return self.escape(name);
        }
        if rest.starts_with('"')
            && let Some(i) = rest.rfind("\"pattern@")
        {
            let (name, id) = rest.split_at(i + "\"pattern@".len());
            self.escape(name);
            return self.name_id(&format!("p{id}"));
        }
        self.escape(rest);
    }

    fn flow_ref(&mut self, f: Option<P<FlowNode>>) {
        let Some(f) = f else { return self.sb.push('-') };
        let next = self.flow_ids.len() + 1;
        let id = *self.flow_ids.entry(f).or_insert(next);
        if id == next {
            self.flows.push(f);
        }
        let _ = write!(self.sb, "#{id}");
    }

    fn flow_list(&mut self, mut l: Option<P<FlowList>>) {
        self.sb.push('[');
        let mut first = true;
        while let Some(list) = l {
            if !first {
                self.sb.push(',');
            }
            first = false;
            self.flow_ref(Some(list.flow));
            l = list.next.get();
        }
        self.sb.push(']');
    }

    fn flow_field(&mut self, tag: &str, f: Option<P<FlowNode>>) {
        if f.is_some() {
            self.sb.push_str(tag);
            self.flow_ref(f);
        }
    }

    fn symbol_ref(&mut self, s: Option<P<Symbol>>) {
        let Some(s) = s else { return self.sb.push('-') };
        let next = self.sym_ids.len() + 1;
        let id = *self.sym_ids.entry(s).or_insert(next);
        if id == next {
            self.symbols.push(s);
        }
        let _ = write!(self.sb, "${id}");
    }

    fn node_ref(&mut self, n: Option<P<Node>>) {
        let Some(n) = n else { return self.sb.push('-') };
        let _ = write!(self.sb, "{}@{}:{}", n.kind() as i16, n.pos(), n.end());
    }

    fn table(&mut self, tag: &str, t: Option<P<SymbolTable>>) {
        let Some(t) = t else { return };
        let _ = write!(self.sb, " {tag}{{");
        for (i, (name, symbol)) in t.entries().into_iter().enumerate() {
            if i > 0 {
                self.sb.push(' ');
            }
            self.name(name);
            self.sb.push(':');
            self.symbol_ref(Some(symbol));
        }
        self.sb.push('}');
    }

    fn visit(
        &mut self,
        n: P<Node>,
        names: &NameResolver<Dumper>,
        references: &ReferenceResolver<Dumper>,
    ) -> bool {
        let _ =
            write!(self.sb, "N {} {} {} {:x}", n.kind() as i16, n.pos(), n.end(), n.flags().bits());
        if let Some(symbol) = n.declaration_data().and_then(|d| d.symbol.get()) {
            self.sb.push_str(" S=");
            self.symbol_ref(Some(symbol));
            self.sb.push_str(" m=");
            let member = references.get_referenced_member_value_declaration(self, n);
            self.node_ref(member);
        }
        if let Some(local_symbol) = n.exportable_data().and_then(|d| d.local_symbol.get()) {
            self.sb.push_str(" LS=");
            self.symbol_ref(Some(local_symbol));
        }
        if let Some(data) = n.locals_container_data() {
            self.table("L", data.locals.get());
            if let Some(next) = data.next_container.get() {
                self.sb.push_str(" next=");
                self.node_ref(Some(next));
            }
        }
        self.flow_field(" f=", n.flow_node());
        self.flow_field(" e=", n.body_data().and_then(|d| d.end_flow_node.get()));
        match n.kind() {
            Kind::Constructor => {
                self.flow_field(" r=", n.as_constructor_declaration().return_flow_node());
            }
            Kind::FunctionDeclaration => {
                self.flow_field(" r=", n.as_function_declaration().return_flow_node());
            }
            Kind::FunctionExpression => {
                self.flow_field(" r=", n.as_function_expression().return_flow_node());
            }
            Kind::ClassStaticBlockDeclaration => {
                self.flow_field(" r=", n.as_class_static_block_declaration().return_flow_node());
            }
            Kind::CaseClause | Kind::DefaultClause => self.flow_field(
                " t=",
                n.case_or_default_clause_data().unwrap().fallthrough_flow_node(),
            ),
            Kind::Identifier => self.resolve(n, names, references),
            _ => {}
        }
        self.sb.push('\n');
        for comment in n.jsdoc(Some(self.file.get())) {
            self.jsdoc(*comment);
        }
        n.for_each_child(&mut |child| self.visit(child, names, references))
    }

    fn jsdoc(&mut self, n: P<Node>) -> bool {
        let _ = write!(
            self.sb,
            "J {} {} {} {:x} ",
            n.kind() as i16,
            n.pos(),
            n.end(),
            n.flags().bits()
        );
        if n.kind() == Kind::Identifier {
            self.escape(n.text());
        }
        self.sb.push('\n');
        n.for_each_child(&mut |child| self.jsdoc(child))
    }

    fn symbol(&mut self, id: usize, s: P<Symbol>) {
        let _ = write!(self.sb, "S ${id} ");
        self.name(s.name());
        let _ = write!(self.sb, " {:x} d=[", s.flags.get().bits());
        for (i, declaration) in s.declarations().iter().enumerate() {
            if i > 0 {
                self.sb.push(',');
            }
            self.node_ref(Some(*declaration));
        }
        self.sb.push_str("] v=");
        self.node_ref(s.value_declaration());
        self.sb.push_str(" p=");
        self.symbol_ref(s.parent());
        self.sb.push_str(" x=");
        self.symbol_ref(s.export_symbol());
        self.table("X", s.exports());
        self.table("M", s.members());
        self.sb.push('\n');
    }

    fn flow_node(&mut self, id: usize, f: P<FlowNode>) {
        let _ = write!(self.sb, "F #{} {:x} ", id, f.flags.get().bits());
        if f.flags.get().intersects(FlowFlags::SwitchClause) {
            let data = f.node.get().unwrap().as_flow_switch_clause_data();
            self.sb.push_str("SW(");
            self.node_ref(Some(data.switch_statement));
            let _ = write!(self.sb, ",{},{})", data.clause_start, data.clause_end);
        } else if f.flags.get().intersects(FlowFlags::ReduceLabel) {
            let data = f.node.get().unwrap().as_flow_reduce_label_data();
            self.sb.push_str("RL(");
            self.flow_ref(Some(data.target));
            self.sb.push(',');
            self.flow_list(data.antecedents);
            self.sb.push(')');
        } else {
            self.node_ref(f.node.get());
        }
        self.sb.push(' ');
        self.flow_ref(f.antecedent());
        self.sb.push(' ');
        self.flow_list(f.antecedents());
        self.sb.push('\n');
    }

    fn diagnostic(&mut self, tag: &str, diag: P<ast::Diagnostic>) {
        let number = |n: Option<u32>| n.map_or(-1, i64::from);
        let _ =
            write!(self.sb, "{tag} {} {} {} ", diag.code(), number(diag.pos()), number(diag.len()));
        self.escape(&diag.localize());
        self.sb.push('\n');
    }
}

type Input = (String, SourceFileParseOptions, tsrs_core::ScriptKind);

fn input(path: &str, flags: &str) -> Result<Input, String> {
    let text = std::fs::read(path).map_err(|e| format!("{path}: {e}"))?;
    let opts = SourceFileParseOptions {
        file_name: path.to_string(),
        path: Path::new(path.to_string()),
        external_module_indicator_options: ast::parseoptions::ExternalModuleIndicatorOptions {
            jsx: flags.contains('j'),
            force: flags.contains('f'),
        },
    };
    Ok((
        tsrs_vfs::internal::decode_bytes(text),
        opts,
        tsrs_core::ensure_script_kind_from_file_name(path),
    ))
}

fn dump(path: &str, flags: &str) -> Result<String, String> {
    let (text, opts, script_kind) = input(path, flags)?;
    let file = tsrs_parser::parse_source_file(opts, &text, script_kind);
    tsrs_binder::bind_source_file(file);
    let mut d = Dumper {
        file,
        sb: String::new(),
        flows: Vec::new(),
        flow_ids: FxHashMap::default(),
        symbols: Vec::new(),
        sym_ids: FxHashMap::default(),
        name_ids: FxHashMap::default(),
    };
    let root = file.as_node();
    d.visit(
        root,
        &Dumper::names(root),
        &new_reference_resolver(options(), ReferenceResolverHooks::default()),
    );
    d.table("G", file.global_exports());
    d.sb.push('\n');
    for p in file.pattern_ambient_modules() {
        d.sb.push_str("P ");
        d.escape(&p.pattern.text);
        let star =
            if let tsrs_core::PatternKind::Wildcard(i) = p.pattern.kind { i as i64 } else { -1 };
        let _ = write!(d.sb, " {star} ");
        d.symbol_ref(Some(p.symbol));
        d.sb.push('\n');
    }
    let mut i = 0;
    while i < d.symbols.len() {
        d.symbol(i + 1, d.symbols[i]);
        i += 1;
    }
    i = 0;
    while i < d.flows.len() {
        d.flow_node(i + 1, d.flows[i]);
        i += 1;
    }
    for diag in file.bind_diagnostics() {
        d.diagnostic("B", *diag);
        for related in diag.related_information() {
            d.diagnostic("R", *related);
        }
    }
    let _ = writeln!(d.sb, "C {}", file.symbol_count.get());
    Ok(d.sb)
}

fn fnv64a(data: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in data {
        h ^= b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args[1].as_str() {
        "dump" => match dump(&args[2], args.get(3).map_or("", String::as_str)) {
            Ok(out) => print!("{out}"),
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1);
            }
        },
        // A tree can be deeper than the stack of the main thread.
        "hash" => {
            std::thread::Builder::new().stack_size(512 << 20).spawn(hash).unwrap().join().unwrap();
        }
        mode @ ("parse" | "both" | "load" | "bind" | "visit" | "climb" | "containers"
        | "resolve") => {
            let number = |i: usize| args.get(i).and_then(|s| s.parse().ok()).unwrap_or(1);
            bench(mode, number(2), number(3));
        }
        _ => {}
    }
}

fn hash() {
    let mut w = std::io::BufWriter::new(std::io::stdout().lock());
    for line in std::io::stdin().lock().lines() {
        let line = line.unwrap();
        let (path, flags) = line.split_once('\t').unwrap_or((&line, ""));
        match std::panic::catch_unwind(|| dump(path, flags)) {
            Ok(Ok(out)) => {
                let _ = writeln!(w, "{:016x} {path}", fnv64a(out.as_bytes()));
            }
            Ok(Err(e)) => eprintln!("{e}"),
            Err(_) => {
                let _ = writeln!(w, "PANIC {path}");
            }
        }
    }
}

/// What a resolver without a checker has.
struct NoHost;

/// Resolves the identifiers in `n` as a checker does it for an expression, and counts those that name a symbol.
fn count_resolved(names: &NameResolver<NoHost>, n: P<Node>) -> usize {
    let message = Some(NameNotFoundMessage::Message(&diagnostics::CANNOT_FIND_NAME_0));
    let mut count = 0;
    if n.kind() == Kind::Identifier
        && names.resolve(&mut NoHost, Some(n), n.text(), VALUE, message, true, false).is_some()
    {
        count = 1;
    }
    n.for_each_child(&mut |child| {
        count += count_resolved(names, child);
        false
    });
    count
}

/// Adds up what `count` says of each node.
fn count_nodes(n: P<Node>, count: &impl Fn(P<Node>) -> usize) -> usize {
    let mut sum = count(n);
    n.for_each_child(&mut |child| {
        sum += count_nodes(child, count);
        false
    });
    sum
}

fn count_ancestors(n: P<Node>) -> usize {
    let mut count = 0;
    let mut parent = n.parent();
    while let Some(p) = parent {
        count += usize::from(p.kind() != Kind::Unknown);
        parent = p.parent();
    }
    count
}

/// The file and the containers of `n`, the walks to an ancestor that Go's checker does most.
fn containers(n: P<Node>) -> usize {
    let start = |n: P<Node>| n.pos().order_key() as usize;
    ast::get_source_file_of_node(n).map_or(0, |f| f.as_node().end().order_key() as usize)
        + ast::get_containing_class(n).map_or(0, start)
        + start(ast::get_this_container(n, true, false))
        + start(ast::get_root_declaration(n))
}

fn bench(mode: &str, rounds: usize, threads: usize) {
    let lines: Vec<String> = std::io::stdin().lock().lines().map(Result::unwrap).collect();
    let read = |line: &String| {
        let (path, flags) = line.split_once('\t').unwrap_or((line, ""));
        input(path, flags).unwrap()
    };
    // The files, unless the threads read them.
    let inputs: Vec<Input> =
        if mode == "load" { Vec::new() } else { lines.iter().map(read).collect() };
    let bytes: usize = inputs.iter().map(|(text, ..)| text.len()).sum();
    let both = matches!(mode, "both" | "load");
    for _ in 0..rounds {
        // Each thread takes the next file that no thread has taken, and binds the files it parsed.
        let next = AtomicUsize::new(0);
        let parsed = Barrier::new(threads);
        let bound: Mutex<Vec<P<SourceFile>>> = Mutex::default();
        let resolved = AtomicUsize::new(0);
        let work = || {
            let mut files = Vec::new();
            let mut symbols = 0;
            let mut start = Instant::now();
            loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(line) = lines.get(i) else { break };
                // `load` hands over the text, as the compiler host does.
                let file = if mode == "load" {
                    let (text, opts, script_kind) = read(line);
                    tsrs_parser::parse_source_file_owned(opts, text, script_kind)
                } else {
                    let (text, opts, script_kind) = &inputs[i];
                    tsrs_parser::parse_source_file(opts.clone(), text, *script_kind)
                };
                if both {
                    tsrs_binder::bind_source_file(file);
                    symbols += file.symbol_count.get();
                }
                files.push(file);
            }
            if mode != "parse" && !both {
                parsed.wait();
                start = Instant::now();
                for file in &files {
                    tsrs_binder::bind_source_file(*file);
                    symbols += file.symbol_count.get();
                }
            }
            if matches!(mode, "visit" | "climb" | "containers" | "resolve") {
                bound.lock().unwrap().append(&mut files);
                parsed.wait();
                let files = bound.lock().unwrap().clone();
                symbols = 0;
                start = Instant::now();
                loop {
                    let i = resolved.fetch_add(1, Ordering::Relaxed);
                    let Some(file) = files.get(i) else { break };
                    let root = file.as_node();
                    symbols += match mode {
                        "visit" => count_nodes(root, &|_| 1),
                        "climb" => count_nodes(root, &|n| {
                            if n.kind() == Kind::Identifier { count_ancestors(n) } else { 0 }
                        }),
                        "containers" => count_nodes(root, &|n| {
                            if n.kind() == Kind::Identifier { containers(n) } else { 0 }
                        }),
                        _ => count_resolved(&NameResolver::new(options(), globals(root)), root),
                    };
                }
            }
            (symbols, start.elapsed())
        };
        // The time of the slowest thread, without the time to start them.
        let done: Vec<_> = std::thread::scope(|scope| {
            let spawn =
                |_| std::thread::Builder::new().stack_size(512 << 20).spawn_scoped(scope, work);
            #[expect(clippy::needless_collect, reason = "all threads start before the first join")]
            let threads: Vec<_> = (0..threads).map(spawn).collect();
            threads.into_iter().map(|t| t.unwrap().join().unwrap()).collect()
        });
        println!(
            "rust {mode}: {} files, {} kB, {} symbols, {threads} threads, {} us",
            lines.len(),
            bytes / 1000,
            done.iter().map(|d| d.0).sum::<usize>(),
            done.iter().map(|d| d.1).max().unwrap().as_micros()
        );
    }
}

// Prints what the pinned Go compiler does with content mappers, for tools/oracle/contentmapper/blood.mjs. Reads scenarios from the file in the first
// argument, one JSON object in each line, and prints an object with the lines of each. The second argument is the number of threads for the steps
// that may run at the same time.
//
//	tsrs-oracle-contentmapper FILE [THREADS]
//	tsrs-oracle-contentmapper serve NAME      be the test mapper NAME of testutil/contentmappertest, on the standard input and output
//
// The kinds of scenarios: "host" runs steps with real mappers; "spanmap", "framing", "message", "results", "text" and "identity" compare functions.
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/hex"
	stdjson "encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"maps"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/contentmapper"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/json"
	"github.com/microsoft/TypeScript/tsc/internal/jsonrpc"
	"github.com/microsoft/TypeScript/tsc/internal/locale"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
	"github.com/microsoft/TypeScript/tsc/internal/testutil/contentmappertest"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
	"github.com/zeebo/xxh3"
)

type mapperSpec struct {
	Package          string            `json:"package"`
	Name             string            `json:"name"`
	Version          string            `json:"version"`
	Contribution     string            `json:"contribution"`
	Exec             []string          `json:"exec"`
	Dir              string            `json:"dir"`
	Dynamic          bool              `json:"dynamic"`
	Options          string            `json:"options"`
	Declared         []string          `json:"declared"`
	Include          []string          `json:"include"`
	OutputExtensions map[string]string `json:"outputExtensions"`
}

type projectSpec struct {
	Config          string `json:"config"`
	Mappers         []int  `json:"mappers"`
	CompilerOptions string `json:"compilerOptions"`
}

type step struct {
	Op      string `json:"op"`
	Slot    int    `json:"slot"`
	Spec    int    `json:"spec"`
	Mapper  int    `json:"mapper"`
	Mappers []int  `json:"mappers"`
	File    string `json:"file"`
	Content string `json:"content"`
	Repeat  int    `json:"repeat"`
	Bytes   bool   `json:"bytes"` // each character of the content is a byte
	Locale  string `json:"locale"`
	Ms      int    `json:"ms"`
	Jsx     bool   `json:"jsx"`
	Force   bool   `json:"force"`
	Steps   []step `json:"steps"`
	Then    []step `json:"then"`
}

type scenario struct {
	Name     string        `json:"name"`
	Kind     string        `json:"kind"`
	Locale   string        `json:"locale"`
	Logger   bool          `json:"logger"`
	Mappers  []mapperSpec  `json:"mappers"`
	Projects []projectSpec `json:"projects"`
	Steps    []step        `json:"steps"`

	Text     string    `json:"text"`
	Pieces   []string  `json:"pieces"`
	Texts    []string  `json:"texts"`
	Tuples   [][]int32 `json:"tuples"`
	Virtual  string    `json:"virtual"`
	Original string    `json:"original"`
	Features []int32   `json:"features"`
}

type output struct {
	Name  string   `json:"name"`
	Lines []string `json:"lines"`
}

func (o *output) add(name string, values ...any) {
	line := name
	for _, value := range values {
		line += "|" + fmt.Sprint(value)
	}
	o.Lines = append(o.Lines, escaped(line))
}

// escaped writes bytes that aren't UTF-8 in a way that JSON keeps.
func escaped(text string) string {
	if utf8.ValidString(text) {
		return text
	}
	var b strings.Builder
	for i, r := range text {
		if r == utf8.RuneError {
			if _, size := utf8.DecodeRuneInString(text[i:]); size == 1 {
				fmt.Fprintf(&b, "\\x%02x", text[i])
				continue
			}
		}
		b.WriteRune(r)
	}
	return b.String()
}

// short names a long text by its length and a hash.
func short(text string) string {
	if len(text) <= 500 {
		return text
	}
	h := fnv.New64a()
	_, _ = h.Write([]byte(text))
	return fmt.Sprintf("%d bytes %016x", len(text), h.Sum64())
}

func latin1(text string) string {
	result := make([]byte, 0, len(text))
	for _, r := range text {
		result = append(result, byte(r))
	}
	return string(result)
}

// ── Errors and results ────────────────────────────────────────────────────────

var transformKinds = []string{"Unknown", "Initialize", "Project", "Request", "Response", "Mappings"}
var projectKinds = []string{"MalformedResponse", "MissingConfigIdentity", "NonAbsoluteWatchedFile", "UnexpectedConfigIdentity", "UnexpectedWatchedFiles"}
var directiveKinds = []string{"InvalidRange", "InvalidPolicy", "ExpectMissingUnusedDiagnostic", "InvalidUnusedDiagnosticIndex", "Overlap"}
var initializeKinds = []string{"ProcessStart", "ProcessExit", "NoResponse", "InvalidResponse", "Request", "PositionEncoding", "EmptyDiagnosticSource", "ReservedDiagnosticSource"}

func (o *output) err(name string, err error) {
	o.add(name+" error", err.Error())
	if e, ok := errors.AsType[*contentmapper.TransformError](err); ok {
		o.add("  transform", transformKinds[e.Kind])
	}
	if e, ok := errors.AsType[*contentmapper.InitializeError](err); ok {
		o.add("  initialize", initializeKinds[e.Kind], e.MapperName, e.Command, e.Detail, e.ExitCode, e.TimeoutSeconds, e.PositionEncoding, e.DiagnosticSource)
	}
	if e, ok := errors.AsType[*contentmapper.ProjectError](err); ok {
		o.add("  project", projectKinds[e.Kind])
	}
	if e, ok := errors.AsType[*contentmapper.DiagnosticDirectiveError](err); ok {
		o.add("  directive", directiveKinds[e.Kind], e.Index, e.SupplementalIndex, e.Policy)
	}
	if e, ok := errors.AsType[*contentmapper.InvalidVirtualExtensionError](err); ok {
		o.add("  extension", e.Extension)
	}
	if e, ok := errors.AsType[*contentmapper.SupplementalFileCollisionError](err); ok {
		o.add("  collision", e.FileName)
	}
	if e, ok := errors.AsType[*spanmap.MappingError](err); ok {
		o.add("  mapping", e.Error())
	}
}

func tuplesText(m *spanmap.SpanMap) string {
	if m == nil {
		return "nil"
	}
	var b strings.Builder
	for _, tuple := range m.Tuples() {
		fmt.Fprint(&b, []int32(tuple))
	}
	return b.String()
}

func directivesText(directives []ast.MappedDiagnosticDirective) string {
	var b strings.Builder
	for _, d := range directives {
		fmt.Fprintf(&b, "[%d %d %d %d %d %d %s %s]", d.OriginalRange.Pos(), d.OriginalRange.End(), d.VirtualRange.Pos(), d.VirtualRange.End(), d.Policy, d.UnusedCode, d.UnusedMessageText, d.Source)
	}
	return b.String()
}

func (o *output) diagnostic(name string, d *ast.Diagnostic) {
	o.add(name, d.Pos(), d.End(), d.Source(), d.Category().Name(), d.Code(), messageText(d))
}

// messageText is empty where Localize panics: a mapper that sends an empty text stops Go.
func messageText(d *ast.Diagnostic) (text string) {
	defer func() { _ = recover() }()
	return d.Localize(locale.Default)
}

func (o *output) mapped(name string, text string, extension string, mappings *spanmap.SpanMap, directives []ast.MappedDiagnosticDirective) {
	o.add(name, extension, short(text))
	o.add("  mappings", short(tuplesText(mappings)))
	if len(directives) > 0 {
		o.add("  directives", directivesText(directives))
	}
}

func (o *output) result(name string, r contentmapper.Result) {
	o.mapped(name, r.Text, r.VirtualExtension, r.Mappings, r.DiagnosticDirectives)
	for _, d := range r.Diagnostics {
		o.diagnostic("  diagnostic", d)
	}
	for _, s := range r.Supplemental {
		o.mapped("  supplemental", s.Text, s.VirtualExtension, s.Mappings, s.DiagnosticDirectives)
	}
}

func (o *output) file(name string, f *ast.SourceFile) {
	options := f.ContentMapperParseOptions()
	o.add(name, f.FileName(), f.OriginalFileName(), f.VirtualFileName(), options.FileName, options.ExternalModuleIndicatorOptions.JSX, options.ExternalModuleIndicatorOptions.Force)
	o.add("  file", int(f.ScriptKind), len(f.Statements.Nodes), f.NodeCount, f.IsDeclarationFile, f.ExternalModuleIndicator != nil, f.CommonJSModuleIndicator != nil)
	o.add("  text", short(f.Text()), short(f.OriginalText()))
	o.add("  mapper", f.IsContentMapped(), f.ContentMapper(), f.IsContentMapperFailureStub(), f.ContentMapperTransformIdentity(), f.IsContentMapperSupplemental(), len(f.SupplementalSourceFiles()))
	o.add("  mappings", short(tuplesText(f.SpanMap())))
	o.add("  directives", directivesText(f.DiagnosticDirectives()))
	for _, d := range f.Diagnostics() {
		o.diagnostic("  diagnostic", d)
	}
}

// ── Hosts ─────────────────────────────────────────────────────────────────────

func compilerOptions(text string) *core.CompilerOptions {
	if text == "" {
		return &core.CompilerOptions{}
	}
	name := tspath.RootedFilePath("/p/tsconfig.json")
	config := `{"files":["a.ts"],"compilerOptions":` + text + `}`
	fs := vfstest.FromMap(map[string]string{string(name): config}, tspath.CaseSensitive)
	value, _ := tsoptions.ParseConfigFileTextToJson(name, tspath.CaseSensitive.PathKey(name.AsPath()), config)
	return tsoptions.ParseJsonConfigFileContent(value, configHost{fs}, "/p", &core.CompilerOptions{}, name, nil, nil).CompilerOptions()
}

type configHost struct{ fs vfs.FS }

func (h configHost) FS() vfs.FS                                                      { return h.fs }
func (h configHost) IsContentMapperPackageAllowed(_ tspath.RootedDirectoryPath) bool { return true }

func (m mapperSpec) mapper() *contentmapper.Mapper {
	result := &contentmapper.Mapper{
		Definition:       contentmapper.Definition{Package: m.Package, Include: m.Include, OutputExtensions: m.OutputExtensions},
		Manifest:         contentmapper.Manifest{Name: m.Name, Version: m.Version, Exec: m.Exec, CompilerOptions: m.Declared, DynamicConfig: m.Dynamic},
		PackageDirectory: tspath.RootedDirectoryPath(m.Dir),
		ContributionID:   m.Contribution,
	}
	if m.Options != "" {
		result.Options = json.Value(m.Options)
	}
	return result
}

type runner struct {
	host     contentmapper.Host
	mappers  []*contentmapper.Mapper
	specs    []contentmapper.ProjectSpec
	projects map[int]contentmapper.Project
	leases   map[int]func()
	inUse    map[int]int // the spec of each project
	threads  int
	mu       sync.Mutex
	log      []string
}

func (r *runner) mapperOf(s step) *contentmapper.Mapper {
	spec := r.specs[r.inUse[s.Slot]]
	if s.Mapper >= len(spec.Mappers) {
		return &contentmapper.Mapper{}
	}
	return spec.Mappers[s.Mapper]
}

func (r *runner) step(o *output, s step) {
	content := s.Content
	if s.Bytes {
		content = latin1(content)
	}
	if s.Repeat > 0 {
		content = strings.Repeat(content, s.Repeat)
	}
	request := contentmapper.Request{FileName: tspath.RootedFilePath(s.File), Content: content}
	project := r.projects[s.Slot]
	switch s.Op {
	case "project":
		project := r.host.Project(r.specs[s.Spec])
		o.add("project", project != nil)
		if project != nil {
			r.projects[s.Slot] = project
			r.inUse[s.Slot] = s.Spec
		}
	case "transform":
		if result, err := project.Transform(r.mapperOf(s), request); err != nil {
			o.err("transform", err)
		} else {
			o.result("transform", result)
		}
	case "direct":
		if result, err := r.host.Transform(r.mappers[s.Mapper], request); err != nil {
			o.err("direct", err)
		} else {
			o.result("direct", result)
		}
	case "parse":
		options := ast.SourceFileParseOptions{FileName: request.FileName, PathKey: tspath.PathKey(s.File), ExternalModuleIndicatorOptions: ast.ExternalModuleIndicatorOptions{JSX: s.Jsx, Force: s.Force}}
		files, err := contentmapper.TransformAndParse(options, content, r.mapperOf(s), project)
		if err != nil {
			o.err("parse", err)
			return
		}
		o.file("canonical", files.Canonical)
		for _, file := range files.Supplemental {
			o.file("supplemental", file)
			o.add("  canonical", file.CanonicalSourceFile() == files.Canonical, strings.TrimPrefix(string(file.PathKey()), s.File))
		}
		if err := contentmapper.CheckSupplementalFileNameCollisions(files, func(name tspath.RootedFilePath) bool { return strings.HasSuffix(string(name), ".1.ts") }); err != nil {
			o.err("collisions", err)
		}
	case "identity":
		if identity, err := project.Identity(r.mapperOf(s)); err != nil {
			o.err("identity", err)
		} else {
			o.add("identity", identity)
		}
	case "identities":
		if identities, err := project.Identities(); err != nil {
			o.err("identities", err)
		} else {
			o.add("identities", strings.Join(identities, ","))
		}
	case "watched":
		if files, err := project.WatchedFiles(); err != nil {
			o.err("watched", err)
		} else {
			o.add("watched", files)
		}
	case "diagnostics":
		for _, d := range project.Diagnostics() {
			var path []string
			for _, segment := range d.Path {
				if segment.IsIndex {
					path = append(path, strconv.Itoa(segment.Index))
				} else {
					path = append(path, fmt.Sprintf("%q", segment.Property))
				}
			}
			o.add("option diagnostic", slices.Index(r.specs[r.inUse[s.Slot]].Mappers, d.Mapper), strings.Join(path, "."), d.Source, d.Code, d.MessageText)
		}
	case "refresh":
		if err := project.Refresh(); err != nil {
			o.err("refresh", err)
		} else {
			o.add("refresh")
		}
	case "close":
		if err := project.Close(); err != nil {
			o.err("close", err)
		} else {
			o.add("close")
		}
	case "acquire":
		r.leases[s.Slot] = r.host.Acquire(core.Map(s.Mappers, func(i int) *contentmapper.Mapper { return r.mappers[i] }))
	case "release":
		r.leases[s.Slot]()
	case "locale":
		tag, ok := locale.Parse(s.Locale)
		if s.Locale == "" {
			tag, ok = locale.Default, true
		}
		if !ok {
			panic("not a locale: " + s.Locale)
		}
		r.host.SetLocale(tag)
	case "closeHost":
		if err := r.host.Close(); err != nil {
			o.err("close host", err)
		}
	case "sleep":
		time.Sleep(time.Duration(s.Ms) * time.Millisecond)
	case "timings":
		timings := r.host.Timings()
		for _, identity := range slices.Sorted(maps.Keys(timings.Mappers)) {
			t := timings.Mappers[identity]
			o.add("timings", identity, t.Spawn.Count, t.Initialize.Count, t.OpenProject.Count, t.CloseProject.Count, t.Transform.Count)
		}
	case "log":
		r.mu.Lock()
		lines := r.log
		r.log = nil
		r.mu.Unlock()
		// The standard error has its own order.
		slices.SortStableFunc(lines, func(a, b string) int { return isError(a) - isError(b) })
		for _, line := range lines {
			o.add("log", short(line))
		}
	case "parallel":
		r.together(o, s.Steps, r.threads, nil)
	case "during":
		r.together(o, s.Steps, len(s.Steps), func(o *output) {
			time.Sleep(time.Duration(s.Ms) * time.Millisecond)
			for _, then := range s.Then {
				r.step(o, then)
			}
		})
	default:
		panic("unknown step " + s.Op)
	}
}

func isError(line string) int {
	if strings.Contains(line, "] stderr: ") {
		return 1
	}
	return 0
}

// together runs the steps on some threads and prints them in their order, and then what `meanwhile` prints.
func (r *runner) together(o *output, steps []step, threads int, meanwhile func(*output)) {
	outputs := make([]output, len(steps)+1)
	var wait sync.WaitGroup
	next := make(chan int, len(steps))
	for i := range steps {
		next <- i
	}
	close(next)
	for range threads {
		wait.Go(func() {
			for i := range next {
				r.step(&outputs[i], steps[i])
			}
		})
	}
	if meanwhile != nil {
		meanwhile(&outputs[len(steps)])
	}
	wait.Wait()
	for _, each := range outputs {
		o.Lines = append(o.Lines, each.Lines...)
	}
}

func (s *scenario) run(o *output, threads int) {
	r := &runner{projects: map[int]contentmapper.Project{}, leases: map[int]func(){}, inUse: map[int]int{}, threads: threads}
	for _, m := range s.Mappers {
		r.mappers = append(r.mappers, m.mapper())
	}
	for _, p := range s.Projects {
		r.specs = append(r.specs, contentmapper.ProjectSpec{
			ConfigFileName:  tspath.RootedFilePath(p.Config),
			Mappers:         core.Map(p.Mappers, func(i int) *contentmapper.Mapper { return r.mappers[i] }),
			CompilerOptions: compilerOptions(p.CompilerOptions),
		})
	}
	tag := locale.Default
	if s.Locale != "" {
		tag, _ = locale.Parse(s.Locale)
	}
	options := contentmapper.HostOptions{}
	if s.Logger {
		options.Logger = func(message string) {
			r.mu.Lock()
			r.log = append(r.log, message)
			r.mu.Unlock()
		}
	}
	r.host = contentmapper.NewHostWithOptions(context.Background(), contentmapper.SpawnerFunc(spawnProcess), tag, options)
	for _, step := range s.Steps {
		r.step(o, step)
	}
	_ = r.host.Close()
}

// ── Functions ─────────────────────────────────────────────────────────────────

func (s *scenario) spanmap(o *output) {
	m, err := spanmap.FromTuples(core.Map(s.Tuples, func(t []int32) spanmap.SegmentTuple { return t }))
	if err != nil {
		o.add("tuples", err)
		return
	}
	o.add("tuples", tuplesText(m))
	if problem := m.Validate(s.Virtual, s.Original); problem != nil {
		o.add("validate", problem)
		return
	}
	features := core.Map(s.Features, func(f int32) spanmap.Feature { return spanmap.Feature(f) })
	line := func(name string, values []any) { o.add(name, fmt.Sprint(values...)) }
	n := core.TextPos(len(s.Virtual) + 2)
	var positions, exact, spans, aliases []any
	for pos := core.TextPos(0); pos <= n; pos++ {
		mapped, fidelity := m.VirtualToOriginalPosition(pos)
		positions = append(positions, fmt.Sprintf("%d/%d ", mapped, fidelity))
		mapped, ok := m.VirtualToOriginalPositionExact(pos)
		exact = append(exact, fmt.Sprintf("%d/%t ", mapped, ok))
		for _, feature := range features {
			mapped, fidelity := m.VirtualToOriginalPositionForFeature(pos, feature)
			positions = append(positions, fmt.Sprintf("%d/%d ", mapped, fidelity))
		}
		for end := max(pos-1, 0); end <= n; end++ {
			r := core.NewTextRange(int(pos), int(end))
			mapped, fidelity := m.VirtualToOriginalSpan(r)
			spans = append(spans, fmt.Sprintf("%d-%d/%d ", mapped.Pos(), mapped.End(), fidelity))
			for _, feature := range features {
				mapped, fidelity := m.VirtualToOriginalSpanForFeature(r, feature)
				spans = append(spans, fmt.Sprintf("%d-%d/%d ", mapped.Pos(), mapped.End(), fidelity))
			}
			if segment, ok := m.AliasForVirtualSpan(r); ok {
				aliases = append(aliases, fmt.Sprintf("%d-%d=%d-%d ", pos, end, segment.OriginalStart, segment.OriginalEnd))
			}
		}
	}
	line("positions", positions)
	line("exact", exact)
	line("spans", spans)
	line("aliases", aliases)
	n = core.TextPos(len(s.Original) + 2)
	var back, backSpans, intersecting []any
	list := func(spans []spanmap.MappedSpan) string {
		var b strings.Builder
		for _, span := range spans {
			fmt.Fprintf(&b, "%d-%d/%d,", span.Span.Pos(), span.Span.End(), span.Fidelity)
		}
		return b.String() + " "
	}
	for pos := core.TextPos(0); pos <= n; pos++ {
		for _, feature := range features {
			for _, p := range m.OriginalToVirtualPositions(pos, feature) {
				back = append(back, fmt.Sprintf("%d/%d,", p.Position, p.Fidelity))
			}
			back = append(back, " ")
			for end := max(pos-1, 0); end <= n; end++ {
				r := core.NewTextRange(int(pos), int(end))
				backSpans = append(backSpans, list(m.OriginalToVirtualSpans(r, feature)))
				intersecting = append(intersecting, list(m.OriginalToVirtualIntersectingSpans(r, feature)))
			}
		}
	}
	line("back", back)
	line("back spans", backSpans)
	line("intersecting", intersecting)
}

// pieces is a reader that returns one piece after the other.
type pieces struct{ list []string }

func (p *pieces) Read(b []byte) (int, error) {
	for len(p.list) > 0 && p.list[0] == "" {
		p.list = p.list[1:]
	}
	if len(p.list) == 0 {
		return 0, io.EOF
	}
	n := copy(b, p.list[0])
	p.list[0] = p.list[0][n:]
	return n, nil
}

func (s *scenario) framing(o *output) {
	reader := jsonrpc.NewReader(&pieces{core.Map(s.Pieces, latin1)})
	for {
		data, err := reader.Read()
		if err != nil {
			o.add("end", err)
			return
		}
		o.add("message", short(string(data)))
	}
}

func message(o *output, text string) {
	var m jsonrpc.Message
	if err := json.Unmarshal([]byte(text), &m); err != nil {
		o.add("error", err)
		return
	}
	data, err := json.Marshal(&m)
	if err != nil {
		o.add("marshal", err)
		return
	}
	o.add("message", m.IsRequest(), m.IsNotification(), m.IsResponse(), string(data))
}

// results reads an answer that has already been a part of a message, which is how the host gets it.
func results(o *output, text string) {
	var m jsonrpc.Message
	if err := json.Unmarshal([]byte(`{"jsonrpc":"2.0","id":1,"result":`+text+"}"), &m); err != nil {
		o.add("invalid")
		return
	}
	text = string(m.Result)
	var initialize contentmapper.InitializeResult
	if err := json.Unmarshal([]byte(text), &initialize); err != nil {
		o.add("initialize error", err)
	} else {
		o.add("initialize", initialize.PositionEncoding, initialize.DiagnosticSource)
	}
	var open contentmapper.OpenProjectResult
	if err := json.Unmarshal([]byte(text), &open); err != nil {
		o.add("open error", err)
	} else {
		o.add("open", open.ConfigIdentity, len(open.WatchedFiles), len(open.OptionDiagnostics))
	}
	var transform contentmapper.TransformResult
	if err := json.Unmarshal([]byte(text), &transform); err != nil {
		o.add("transform error", err)
	} else {
		o.add("transform", transform.Text, transform.Extension, len(transform.Mappings), len(transform.Diagnostics), len(transform.Supplemental), transform.DiagnosticDirectives != nil)
	}
}

func text(o *output, text string) {
	m := ast.ComputePositionMap(text)
	var utf16, utf8 []any
	end := m.UTF8ToUTF16(len(text))
	for i := range len(text) + 1 {
		utf16 = append(utf16, m.UTF8ToUTF16(i))
	}
	for i := range end + 1 {
		utf8 = append(utf8, m.UTF16ToUTF8(i))
	}
	o.add("map", m.IsAsciiOnly(), fmt.Sprint(utf16...), fmt.Sprint(utf8...))
	hash := xxh3.Hash128([]byte(text)).Bytes()
	o.add("hash", hex.EncodeToString(hash[:]))
	o.add("quoted", fmt.Sprintf("%q", text))
	if data, err := json.Marshal(text); err == nil {
		o.add("json", string(data))
	}
}

func (s *scenario) identity(o *output) {
	for _, p := range s.Projects {
		options := compilerOptions(p.CompilerOptions)
		data, err := json.Marshal(options)
		o.add("options", string(data), err)
		for _, i := range p.Mappers {
			mapper := s.Mappers[i].mapper()
			identity := mapper.TransformIdentity(options).Bytes()
			o.add("mapper", mapper.Identity(), mapper.DiagnosticName(), hex.EncodeToString(identity[:]))
			declared, err := mapper.MarshalDeclaredOptions(options)
			if err != nil {
				o.add("declared", err)
				continue
			}
			data, err := json.Marshal(declared)
			o.add("declared", string(data), err)
		}
	}
}

func serve(name string) {
	child, err := contentmappertest.NewSpawner().Spawn([]string{name}, "", os.Stderr)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	go func() {
		_, _ = io.Copy(child, os.Stdin)
		os.Exit(0)
	}()
	_, _ = io.Copy(os.Stdout, child)
}

func main() {
	_ = diagnostics.CategoryError
	if os.Args[1] == "serve" {
		serve(os.Args[2])
		return
	}
	threads := 1
	if len(os.Args) > 2 {
		threads, _ = strconv.Atoi(os.Args[2])
	}
	data, err := os.ReadFile(os.Args[1])
	if err != nil {
		panic(err)
	}
	out := bufio.NewWriter(os.Stdout)
	defer out.Flush()
	encoder := stdjson.NewEncoder(out)
	encoder.SetEscapeHTML(false)
	for line := range bytes.Lines(data) {
		var s scenario
		if err := stdjson.Unmarshal(line, &s); err != nil {
			panic(err)
		}
		o := output{Name: s.Name, Lines: []string{}}
		switch s.Kind {
		case "host":
			s.run(&o, threads)
		case "spanmap":
			s.spanmap(&o)
		case "framing":
			s.framing(&o)
		case "message":
			for _, t := range s.Texts {
				message(&o, latin1(t))
			}
		case "results":
			for _, t := range s.Texts {
				results(&o, latin1(t))
			}
		case "text":
			for _, t := range s.Texts {
				text(&o, latin1(t))
			}
		case "identity":
			s.identity(&o)
		default:
			panic("unknown kind " + s.Kind)
		}
		if err := encoder.Encode(o); err != nil {
			panic(err)
		}
		out.Flush()
	}
}

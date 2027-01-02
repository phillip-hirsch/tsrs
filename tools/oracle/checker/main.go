// tsrs-oracle-checker: ground truth for the symbols and types of a program.
//
// Reads JSON-lines scenarios on stdin (the same ones as tsrs-oracle-program) and writes one JSON line for each scenario and order
// with the answers of a fresh checker. A question that needs one of the functions that the Blood version doesn't have yet is asked
// too: it stops there. Such a question is then left out, and the others are asked again in another fresh checker, until none stops.
//
//	tsrs-oracle-checker [-full] [-orders source,backwards,types] [-count FILE] < scenarios
//
// Without -full only a hash of the answers is written. -count writes how often each function was called and by how many questions.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"hash/fnv"
	"os"
	"runtime"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/collections"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/osvfs"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

type scenario struct {
	Name          string                     `json:"name"`
	Cwd           string                     `json:"cwd"`
	CaseSensitive bool                       `json:"caseSensitive"`
	Disk          bool                       `json:"disk"`
	Files         map[string]json.RawMessage `json:"files"`
	Args          []string                   `json:"args"`
	Config        string                     `json:"config"`
	Libs          bool                       `json:"libs"` // ask about the library files too
	// Only the files whose number leaves Part when it is divided by Parts, or all if that is 0. For measurements.
	Part  int `json:"part"`
	Parts int `json:"parts"`
}

type output struct {
	Name  string            `json:"name"`
	Order string            `json:"order"`
	Hash  string            `json:"hash"`
	Count int               `json:"count"`           // questions
	Stops map[string]int    `json:"stops"`           // how many questions need each missing function
	Skip  []int             `json:"skip"`            // the numbers of the questions that were left out
	Keys  map[string]string `json:"keys,omitempty"`  // these questions, with -full
	Lines []string          `json:"lines,omitempty"` // the answers, with -full
	Error string            `json:"error,omitempty"`
}

// host keeps the library files, which are the same in most scenarios. Programs share parsed files in the language server too.
type host struct {
	compiler.CompilerHost
}

var libFiles sync.Map

func (h *host) GetSourceFile(opts ast.SourceFileParseOptions) *ast.SourceFile {
	if !strings.HasPrefix(opts.FileName.AsString(), bundled.LibPath().AsString()) {
		return h.CompilerHost.GetSourceFile(opts)
	}
	if file, ok := libFiles.Load(opts); ok {
		return file.(*ast.SourceFile)
	}
	file := h.CompilerHost.GetSourceFile(opts)
	libFiles.Store(opts, file)
	return file
}

func load(s *scenario) *compiler.Program {
	cwd := tspath.RootedDirectoryPath(core.IfElse(s.Cwd == "", "/", s.Cwd))
	caseSensitivity := core.IfElse(s.CaseSensitive, tspath.CaseSensitive, tspath.CaseInsensitive)
	files := map[string]any{}
	for path, raw := range s.Files {
		var text string
		if json.Unmarshal(raw, &text) == nil {
			files[path] = text
			continue
		}
		var link struct{ Symlink string }
		if err := json.Unmarshal(raw, &link); err != nil {
			panic(err)
		}
		files[path] = vfstest.Symlink(link.Symlink)
	}
	var fs vfs.FS
	if s.Disk {
		fs = bundled.WrapFS(osvfs.FS())
	} else {
		fs = bundled.WrapFS(vfstest.FromMap(files, caseSensitivity))
	}
	parsed := tsoptions.ParseCommandLine(s.Args, fs, cwd)
	if s.Config != "" {
		raw := collections.NewOrderedMapWithSizeHint[string, any](1)
		raw.Set("compilerOptions", parsed.Raw)
		config, _ := tsoptions.GetParsedCommandLineOfConfigFile(tspath.ToRootedFilePath(s.Config, cwd), parsed.CompilerOptions(), raw, tsoptions.NewDefaultParseConfigHost(fs), nil)
		if config == nil {
			return nil
		}
		parsed = config
	}
	program, err := compiler.NewProgram(context.Background(), compiler.ProgramOptions{
		ProgramConfig: compiler.ProgramConfig{Config: parsed, SingleThreaded: core.TSTrue},
		ProgramHosts: compiler.ProgramHosts{Host: &host{compiler.NewCompilerHost(fs, bundled.LibPath(), nil, func(*diagnostics.Message, ...any) {}, nil)}},
	})
	if err != nil {
		panic(err)
	}
	return program
}

// ask asks again until a pass has no question that stops.
const most = 1000 // rounds

func ask(program *compiler.Program, files []*ast.SourceFile, order string, full bool) output {
	o := output{Order: order, Stops: map[string]int{}, Skip: []int{}}
	skip := map[string]string{}
	for round := 0; ; round++ {
		if counting != nil {
			counting.begin()
		}
		result := checker.OracleRun(program, files, order, skip, counting.hook())
		if os.Getenv("ORACLE_ROUNDS") != "" {
			fmt.Fprintln(os.Stderr, "round", round, len(result.Fresh), len(skip), len(result.Lines), strings.SplitN(result.Crashed, "goroutine", 2)[0])
		}
		for key, name := range result.Fresh {
			skip[key] = name
			if strings.HasPrefix(name, "panic: ") { // not one of ours, so Go has no answer
				if os.Getenv("ORACLE_STACK") != "" {
					fmt.Fprintln(os.Stderr, result.Crashed)
				}
				o.Error = name
				return o
			}
		}
		if len(result.Fresh) > 0 {
			if round == most {
				o.Error = "too many rounds"
				return o
			}
			continue
		}
		hash := fnv.New64a()
		for i, line := range result.Lines {
			hash.Write([]byte(line))
			hash.Write([]byte{'\n'})
			if line == "-" {
				o.Skip = append(o.Skip, i)
			}
		}
		// The ones that no longer come up, since what led to them is left out, count too.
		for _, name := range skip {
			o.Stops[name]++
		}
		o.Count = len(result.Lines)
		o.Hash = fmt.Sprintf("%016x", hash.Sum64())
		if full {
			o.Keys = skip
			o.Lines = result.Lines
		}
		return o
	}
}

// watchMemory ends the program before it takes the whole machine.
func watchMemory() {
	debug.SetMemoryLimit(1 << 30)
	go func() {
		for {
			var stats runtime.MemStats
			runtime.ReadMemStats(&stats)
			if stats.HeapAlloc > 2<<30 {
				fmt.Fprintln(os.Stderr, "stopped at 2 GB of memory")
				os.Exit(3)
			}
			time.Sleep(200 * time.Millisecond)
		}
	}()
}

func main() {
	full := flag.Bool("full", false, "write the answers")
	orders := flag.String("orders", "source,backwards,types", "the orders in which to ask")
	count := flag.String("count", "", "write calls of functions to this file")
	flag.BoolVar(&checker.OracleCounts, "counts", false, "write with each answer how many types there are")
	flag.Parse()
	watchMemory()
	debug.SetMaxStack(512 << 20)
	if *count != "" {
		counting = newCounter(*count)
		defer counting.write()
	}
	out := bufio.NewWriterSize(os.Stdout, 1<<20)
	defer out.Flush()
	encoder := json.NewEncoder(out)
	encoder.SetEscapeHTML(false)
	decoder := json.NewDecoder(bufio.NewReaderSize(os.Stdin, 1<<20))
	for decoder.More() {
		var s scenario
		if err := decoder.Decode(&s); err != nil {
			panic(err)
		}
		results := func() (results []output) {
			defer func() {
				if err := recover(); err != nil {
					if os.Getenv("ORACLE_STACK") != "" {
						debug.PrintStack()
					}
					results = []output{{Error: fmt.Sprint("panic: ", err)}}
				}
			}()
			program := load(&s)
			if program == nil {
				return []output{{Error: "no config"}}
			}
			program.BindSourceFiles()
			var files []*ast.SourceFile
			for _, file := range program.SourceFiles() {
				if s.Libs || !program.IsSourceFileDefaultLibrary(file.PathKey()) {
					files = append(files, file)
				}
			}
			if s.Parts != 0 {
				all := files
				files = nil
				for i := s.Part; i < len(all); i += s.Parts {
					files = append(files, all[i])
				}
			}
			for _, order := range strings.Split(*orders, ",") {
				results = append(results, ask(program, files, order, *full))
			}
			return results
		}()
		for _, o := range results {
			o.Name = s.Name
			if err := encoder.Encode(o); err != nil {
				panic(err)
			}
		}
		out.Flush() // the next program may be one that Go crashes on
	}
}

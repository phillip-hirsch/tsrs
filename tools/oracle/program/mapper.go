// A content mapper for the scenarios of mappers.mjs: "tsrs-oracle-program mapper PLAN". PLAN is an
// object in JSON that says how the mapper starts and opens projects. What it makes of a file is in
// the first line of the file, "#" and an object in JSON; the rest is its TypeScript.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
	"time"
	"unicode/utf16"
)

type mapperPlan struct {
	Exit        bool            `json:"exit"`       // ends at once
	Initialize  json.RawMessage `json:"initialize"` // the answer, in place of the usual one
	Source      string          `json:"source"`
	Encoding    string          `json:"encoding"`
	OpenProject json.RawMessage `json:"openProject"`
	OpenError   string          `json:"openError"`
	Extension   string          `json:"extension"` // of the files that name none
}

type mappedText struct {
	Text       string          `json:"text"`   // before the rest of the file
	Synth      bool            `json:"synth"`  // without the rest of the file
	Extension  *string         `json:"extension"`
	Mappings   json.RawMessage `json:"mappings"`
	Directives json.RawMessage `json:"directives"`
}

type filePlan struct {
	mappedText
	Supplemental []mappedText    `json:"supplemental"`
	Diagnostics  json.RawMessage `json:"diagnostics"`
	Result       json.RawMessage `json:"result"` // the whole answer
	Error        string          `json:"error"`
	Exit         bool            `json:"exit"`
	Sleep        int             `json:"sleep"` // in milliseconds
}

func (p *mapperPlan) length(text string) int {
	if p.Encoding == "utf-16" {
		return len(utf16.Encode([]rune(text)))
	}
	return len(text)
}

func (p *mapperPlan) output(m mappedText, content string, rest string) map[string]any {
	text := m.Text
	if !m.Synth {
		text += rest
	}
	result := map[string]any{"text": text, "extension": p.Extension}
	if m.Extension != nil {
		result["extension"] = *m.Extension
	}
	if m.Mappings != nil {
		result["mappings"] = m.Mappings
	} else if !m.Synth {
		length := p.length(rest)
		result["mappings"] = [][]int{{p.length(m.Text), length, p.length(content) - length, length, 0}}
	}
	if m.Directives != nil {
		result["diagnosticDirectives"] = m.Directives
	}
	return result
}

func (p *mapperPlan) transform(content string) (any, string) {
	first, rest, _ := strings.Cut(content, "\n")
	var file filePlan
	if !strings.HasPrefix(first, "#") {
		rest = content
	} else if err := json.Unmarshal([]byte(first[1:]), &file); err != nil {
		return nil, err.Error()
	}
	time.Sleep(time.Duration(file.Sleep) * time.Millisecond)
	switch {
	case file.Exit:
		os.Exit(5)
	case file.Error != "":
		return nil, file.Error
	case file.Result != nil:
		return file.Result, ""
	}
	result := p.output(file.mappedText, content, rest)
	if file.Diagnostics != nil {
		result["diagnostics"] = file.Diagnostics
	}
	var supplemental []any
	for _, extra := range file.Supplemental {
		supplemental = append(supplemental, p.output(extra, content, rest))
	}
	if supplemental != nil {
		result["supplemental"] = supplemental
	}
	return result, ""
}

func runMapper(text string) {
	plan := mapperPlan{Source: "mapper", Encoding: "utf-8", Extension: ".ts"}
	if err := json.Unmarshal([]byte(text), &plan); err != nil {
		panic(err)
	}
	if plan.Exit {
		os.Exit(7)
	}
	in := bufio.NewReader(os.Stdin)
	for {
		length := 0
		for {
			line, err := in.ReadString('\n')
			if err != nil {
				return
			}
			if line == "\r\n" {
				break
			}
			_, _ = fmt.Sscanf(line, "Content-Length: %d", &length)
		}
		message := make([]byte, length)
		if _, err := io.ReadFull(in, message); err != nil {
			return
		}
		var request struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params struct {
				Content string `json:"content"`
			} `json:"params"`
		}
		if err := json.Unmarshal(message, &request); err != nil {
			panic(err)
		}
		var result any
		failure := ""
		switch request.Method {
		case "initialize":
			result = map[string]string{"positionEncoding": plan.Encoding, "diagnosticSource": plan.Source}
			if plan.Initialize != nil {
				result = plan.Initialize
			}
		case "openProject":
			result, failure = map[string]string{}, plan.OpenError
			if plan.OpenProject != nil {
				result = plan.OpenProject
			}
		case "transform":
			result, failure = plan.transform(request.Params.Content)
		}
		if request.ID == nil {
			continue
		}
		answer := map[string]any{"jsonrpc": "2.0", "id": request.ID}
		if failure != "" {
			answer["error"] = map[string]any{"code": -32000, "message": failure}
		} else {
			answer["result"] = result
		}
		encoded, err := json.Marshal(answer)
		if err != nil {
			panic(err)
		}
		fmt.Printf("Content-Length: %d\r\n\r\n%s", len(encoded), encoded)
	}
}

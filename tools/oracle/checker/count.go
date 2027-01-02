package main

import (
	"encoding/json"
	"os"

	"github.com/microsoft/TypeScript/tsc/internal/checker"
)

// counter notes which functions of the checker each question calls. It shows what the next part of the port unlocks.
type counter struct {
	file      string
	last      [len(checker.OracleHits)]uint32
	Calls     [len(checker.OracleHits)]uint64
	Questions [len(checker.OracleHits)]uint64
	Total     uint64
}

var counting *counter

func newCounter(file string) *counter { return &counter{file: file} }

func (c *counter) begin() { c.last = checker.OracleHits }

func (c *counter) hook() func(string) {
	if c == nil {
		return nil
	}
	return func(string) {
		c.Total++
		for i, n := range checker.OracleHits {
			if n != c.last[i] {
				c.Questions[i]++
				c.Calls[i] += uint64(n - c.last[i])
			}
		}
		c.last = checker.OracleHits
	}
}

func (c *counter) write() {
	text, err := json.Marshal(map[string]any{"calls": c.Calls, "questions": c.Questions, "total": c.Total})
	if err != nil {
		panic(err)
	}
	if err := os.WriteFile(c.file, text, 0o644); err != nil {
		panic(err)
	}
}

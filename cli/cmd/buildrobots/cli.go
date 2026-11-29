package main

import (
	"fmt"
	"io"
	"os/exec"
	"strings"
)

// FlagDoc documents one CLI flag and its default value for help output.
type FlagDoc struct {
	Name    string
	Default string
	Help    string
}

// CommandSpec defines a CLI command or subcommand in the buildrobots command tree.
type CommandSpec struct {
	Name        string
	Summary     string
	Usage       string
	Description string
	Flags       []FlagDoc
	Examples    []string
	Subcommands []*CommandSpec
	Run         func(ctx *Context, args []string) int
}

func allCommands() []*CommandSpec {
	return []*CommandSpec{
		buildCommand(),
		testCommand(),
		devCommand(),
		serveCommand(),
		deployCommand(),
		authCommand(),
		codeCommand(),
		gitCommand(),
		helpCommand(),
	}
}

func findCommand(list []*CommandSpec, name string) *CommandSpec {
	for _, cmd := range list {
		if cmd.Name == name {
			return cmd
		}
	}
	return nil
}

func dispatch(ctx *Context, args []string) int {
	cmds := allCommands()
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" {
		printRootHelp(ctx.Stdout, cmds)
		return 0
	}
	if args[0] == "help" {
		return runHelpCommand(ctx, args[1:], cmds)
	}
	cmd := findCommand(cmds, args[0])
	if cmd == nil {
		fmt.Fprintf(ctx.Stderr, "unknown command %q\n\n", args[0])
		printRootHelp(ctx.Stderr, cmds)
		return 2
	}
	return dispatchCommand(ctx, cmd, args[1:])
}

func dispatchCommand(ctx *Context, cmd *CommandSpec, args []string) int {
	// Auth enforces a strict no-argument-echoing contract inside runAuth.
	if cmd.Name == "auth" {
		return cmd.Run(ctx, args)
	}
	if len(args) == 1 && isHelp(args[0]) {
		printCommandHelp(ctx.Stdout, cmd, "")
		return 0
	}
	if len(args) > 0 && args[0] == "help" {
		if len(args) == 1 {
			printCommandHelp(ctx.Stdout, cmd, "")
			return 0
		}
		if sub := findCommand(cmd.Subcommands, args[1]); sub != nil {
			printCommandHelp(ctx.Stdout, sub, cmd.Name)
			return 0
		}
		fmt.Fprintf(ctx.Stderr, "unknown subcommand %q for %q\n\n", args[1], cmd.Name)
		printCommandHelp(ctx.Stderr, cmd, "")
		return 2
	}
	if len(args) > 0 && len(cmd.Subcommands) > 0 && !strings.HasPrefix(args[0], "-") {
		if sub := findCommand(cmd.Subcommands, args[0]); sub != nil {
			for _, a := range args[1:] {
				if a == "-h" || a == "--help" {
					printCommandHelp(ctx.Stdout, sub, cmd.Name)
					return 0
				}
			}
			return sub.Run(ctx, args[1:])
		}
		if cmd.Run == nil {
			fmt.Fprintf(ctx.Stderr, "unknown subcommand %q for %q\n\n", args[0], cmd.Name)
			printCommandHelp(ctx.Stderr, cmd, "")
			return 2
		}
	}
	for _, a := range args {
		if a == "-h" || a == "--help" {
			printCommandHelp(ctx.Stdout, cmd, "")
			return 0
		}
	}
	if cmd.Run == nil {
		printCommandHelp(ctx.Stdout, cmd, "")
		return 0
	}
	return cmd.Run(ctx, args)
}

func helpCommand() *CommandSpec {
	return &CommandSpec{
		Name:    "help",
		Summary: "Show help for buildrobots or a specific command",
		Usage:   "buildrobots help [command] [subcommand]",
		Flags: []FlagDoc{
			{Name: "-h, --help", Default: "false", Help: "Show help for any command or subcommand"},
		},
		Examples: []string{
			"buildrobots help",
			"buildrobots help build",
			"buildrobots help code",
		},
	}
}

func runHelpCommand(ctx *Context, args []string, cmds []*CommandSpec) int {
	if len(args) == 0 || (len(args) == 1 && (args[0] == "-h" || args[0] == "--help")) {
		printRootHelp(ctx.Stdout, cmds)
		return 0
	}
	cmd := findCommand(cmds, args[0])
	if cmd == nil {
		fmt.Fprintf(ctx.Stderr, "unknown command %q\n\n", args[0])
		printRootHelp(ctx.Stderr, cmds)
		return 2
	}
	if len(args) == 1 {
		printCommandHelp(ctx.Stdout, cmd, "")
		return 0
	}
	if sub := findCommand(cmd.Subcommands, args[1]); sub != nil {
		printCommandHelp(ctx.Stdout, sub, cmd.Name)
		return 0
	}
	fmt.Fprintf(ctx.Stderr, "unknown subcommand %q for %q\n\n", args[1], cmd.Name)
	printCommandHelp(ctx.Stderr, cmd, "")
	return 2
}

func gitCommand() *CommandSpec {
	return &CommandSpec{
		Name:        "git",
		Summary:     "Inspect repository branch, working tree, commits, and Git LFS status",
		Usage:       "buildrobots git <status|branch|log|lfs>",
		Description: "Read-only repository inspection helpers for the buildrobots workspace.",
		Subcommands: []*CommandSpec{
			{
				Name:    "status",
				Summary: "Show short git status for the repository",
				Usage:   "buildrobots git status",
				Run: func(ctx *Context, args []string) int {
					return runGitSubcommand(ctx, "status", "-sb")
				},
			},
			{
				Name:    "branch",
				Summary: "Show local branches",
				Usage:   "buildrobots git branch",
				Run: func(ctx *Context, args []string) int {
					return runGitSubcommand(ctx, "branch", "-vv")
				},
			},
			{
				Name:    "log",
				Summary: "Show recent commits",
				Usage:   "buildrobots git log",
				Run: func(ctx *Context, args []string) int {
					return runGitSubcommand(ctx, "log", "-n", "10", "--oneline")
				},
			},
			{
				Name:    "lfs",
				Summary: "Show Git LFS tracked file status without downloading pointers",
				Usage:   "buildrobots git lfs",
				Run: func(ctx *Context, args []string) int {
					return runGitSubcommand(ctx, "lfs", "ls-files")
				},
			},
		},
		Examples: []string{
			"buildrobots git status",
			"buildrobots git log",
			"buildrobots git lfs",
		},
	}
}

func runGitSubcommand(ctx *Context, gitArgs ...string) int {
	root, err := ctx.requireRoot()
	if err != nil {
		ctx.Logger.Error("git failed: %v", err)
		return 1
	}
	gitBin, err := exec.LookPath("git")
	if err != nil {
		ctx.Logger.Error("git not found on PATH")
		return 1
	}
	cmd := exec.Command(gitBin, gitArgs...)
	cmd.Dir = root
	out, err := cmd.CombinedOutput()
	if len(out) > 0 {
		_, _ = io.WriteString(ctx.Stdout, string(out))
	}
	if err != nil {
		ctx.Logger.Error("git %s failed: %v", strings.Join(gitArgs, " "), err)
		return 1
	}
	return 0
}

func printRootHelp(w io.Writer, cmds []*CommandSpec) {
	fmt.Fprintln(w, "buildrobots - Go CLI (template3 layout) for Python + Blender robotics scenes")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Usage:")
	fmt.Fprintln(w, "  buildrobots <command> [subcommand] [flags]")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Commands:")
	for _, cmd := range cmds {
		fmt.Fprintf(w, "  %-10s %s\n", cmd.Name, cmd.Summary)
	}
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Common flags:")
	fmt.Fprintln(w, "  -h, --help   Show help for any command or subcommand (default: false)")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Examples:")
	fmt.Fprintln(w, "  buildrobots auth status                  # check Go, Python, Blender, git-lfs, and config")
	fmt.Fprintln(w, "  buildrobots build                        # compile Python scripts, run Blender if present, write dist/ + .sha256")
	fmt.Fprintln(w, "  buildrobots test                         # run go test ./... and Python checks, write logs/")
	fmt.Fprintln(w, "  buildrobots dev --addr 127.0.0.1:8787    # local preview of README, scenes, renders, and /code")
	fmt.Fprintln(w, "  buildrobots deploy                       # dry-run deployment plan (makes no remote changes)")
	fmt.Fprintln(w, "  buildrobots code package                 # package repository source for /code")
}

func printCommandHelp(w io.Writer, cmd *CommandSpec, parent string) {
	fullName := "buildrobots " + cmd.Name
	if parent != "" {
		fullName = "buildrobots " + parent + " " + cmd.Name
	}
	fmt.Fprintf(w, "%s - %s\n\n", fullName, cmd.Summary)
	if strings.TrimSpace(cmd.Description) != "" {
		fmt.Fprintf(w, "%s\n\n", strings.TrimSpace(cmd.Description))
	}
	fmt.Fprintln(w, "Usage:")
	for _, line := range strings.Split(strings.TrimSpace(cmd.Usage), "\n") {
		fmt.Fprintf(w, "  %s\n", strings.TrimSpace(line))
	}
	if len(cmd.Subcommands) > 0 {
		fmt.Fprintln(w)
		fmt.Fprintln(w, "Subcommands:")
		for _, sub := range cmd.Subcommands {
			fmt.Fprintf(w, "  %-14s %s\n", sub.Name, sub.Summary)
		}
	}
	if len(cmd.Flags) > 0 {
		fmt.Fprintln(w)
		fmt.Fprintln(w, "Flags:")
		for _, fl := range cmd.Flags {
			fmt.Fprintf(w, "  %-24s %s (default: %s)\n", fl.Name, fl.Help, fl.Default)
		}
	}
	if len(cmd.Examples) > 0 {
		fmt.Fprintln(w)
		fmt.Fprintln(w, "Examples:")
		for _, ex := range cmd.Examples {
			fmt.Fprintf(w, "  %s\n", ex)
		}
	}
}

// reorderFlags moves flags appearing after positional arguments ahead of positionals.
func reorderFlags(args []string, boolFlags map[string]bool) []string {
	var flagsPart, posPart []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			posPart = append(posPart, args[i:]...)
			break
		}
		if strings.HasPrefix(a, "-") && len(a) > 1 {
			flagsPart = append(flagsPart, a)
			if !strings.Contains(a, "=") {
				name := strings.TrimLeft(a, "-")
				if !boolFlags[name] && i+1 < len(args) {
					i++
					flagsPart = append(flagsPart, args[i])
				}
			}
			continue
		}
		posPart = append(posPart, a)
	}
	return append(flagsPart, posPart...)
}

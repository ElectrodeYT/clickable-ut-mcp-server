# Contributing to Clickable MCP Server

Thank you for your interest in contributing to the Clickable MCP Server!

## Development Setup

1. Clone the repository
2. Install dependencies:
   ```bash
   npm install
   ```
3. Make your changes in the `src/` directory
4. Build the project:
   ```bash
   npm run build
   ```
5. Test your changes:
   ```bash
   npm run dev
   ```

## Project Structure

```
clickable-ut-mcp-server/
├── src/
│   └── index.ts          # Main server implementation
├── build/                # Compiled JavaScript output
├── examples/             # Example configurations
├── package.json          # Node.js package configuration
├── tsconfig.json         # TypeScript configuration
└── README.md             # Documentation
```

## Adding New Tools

To add a new tool to the server:

1. Add the tool definition to the `TOOLS` array in `src/index.ts`:
   ```typescript
   {
     name: "clickable_newtool",
     description: "Description of what the tool does",
     inputSchema: {
       type: "object",
       properties: {
         param1: {
           type: "string",
           description: "Parameter description",
         },
       },
       required: ["param1"],
     },
   }
   ```

2. Add a case in the switch statement in the `CallToolRequestSchema` handler:
   ```typescript
   case "clickable_newtool": {
     clickableArgs = ["newtool"];
     if (toolArgs.param1) {
       clickableArgs.push("--param1", toolArgs.param1);
     }
     break;
   }
   ```

3. Update the README.md with documentation for the new tool

## Testing

Before submitting a pull request:

1. Ensure your code builds without errors:
   ```bash
   npm run build
   ```

2. Test the server functionality:
   ```bash
   ./test.sh
   ```

3. Test with actual clickable commands if possible

## Code Style

- Use TypeScript for all source code
- Follow the existing code style and formatting
- Add comments for complex logic
- Use descriptive variable and function names

## Submitting Changes

1. Fork the repository
2. Create a new branch for your feature:
   ```bash
   git checkout -b feature/your-feature-name
   ```
3. Make your changes
4. Commit with clear, descriptive messages:
   ```bash
   git commit -m "Add support for clickable newtool command"
   ```
5. Push to your fork:
   ```bash
   git push origin feature/your-feature-name
   ```
6. Open a pull request with a clear description of your changes

## Reporting Issues

When reporting issues, please include:

- Clickable version (`clickable --version`)
- Node.js version (`node --version`)
- Operating system
- Steps to reproduce the issue
- Expected vs actual behavior
- Any error messages or logs

## Questions?

If you have questions about contributing, feel free to open an issue for discussion.

## License

By contributing, you agree that your contributions will be licensed under the same MIT License that covers this project.

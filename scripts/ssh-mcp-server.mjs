// Kept so 1.4.5 package validators can accept the 1.4.6 update bundle.
process.stderr.write('The legacy SSH MCP bridge was removed. Use native SSH server tabs.\n');
process.exitCode = 1;

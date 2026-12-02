// Kept so 1.4.5 package validators can accept the 1.4.6 update bundle.
const response = process.argv[2] === 'SessionStart' ? {} : {
  decision: 'ask',
  reason: 'The legacy SSH boundary hook was removed. Use native SSH server tabs.'
};
process.stdout.write(JSON.stringify(response) + '\n');

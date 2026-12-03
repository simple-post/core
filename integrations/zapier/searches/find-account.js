const { listAccounts } = require('../lib/simplepost');

module.exports = {
  key: 'find_account',
  noun: 'Account',
  display: {
    label: 'Find Account',
    description: 'Finds a connected social account by name, username, account ID, or platform.',
  },
  operation: {
    inputFields: [
      {
        key: 'query',
        label: 'Name, username, or platform',
        type: 'string',
        required: true,
        helpText: 'Enter an account name, @username, account ID, or platform.',
      },
    ],
    perform: async (z, bundle) => {
      const query = String(bundle.inputData.query || '').trim().toLowerCase().replace(/^@/, '');
      if (!query) throw new z.errors.Error('Enter an account name, ID, username, or platform.', 'MissingAccountQuery', 400);
      const accounts = await listAccounts(z, bundle);
      const fields = (account) => [account.id, account.username, account.displayName, account.platform]
        .filter(Boolean).map((value) => String(value).toLowerCase().replace(/^@/, ''));
      const exact = accounts.filter((account) => fields(account).includes(query));
      if (exact.length > 0) return exact;
      return accounts.filter((account) => fields(account).some((value) => value.includes(query)));
    },
    sample: {
      id: 'cm0account123',
      name: 'Example Studio (@examplestudio) · social',
      platform: 'social',
      username: 'examplestudio',
      displayName: 'Example Studio',
      needsReconnect: false,
    },
    outputFields: [
      { key: 'id', label: 'Account ID' },
      { key: 'name', label: 'Account name' },
      { key: 'platform', label: 'Platform' },
      { key: 'username', label: 'Username' },
      { key: 'displayName', label: 'Display name' },
      { key: 'needsReconnect', label: 'Needs reconnect', type: 'boolean' },
    ],
  },
};

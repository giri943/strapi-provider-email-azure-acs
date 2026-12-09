module.exports = ({ env }) => ({
  email: {
    config: {
      provider: 'strapi-provider-email-azure-acs',
      providerOptions: {
        connectionString: env('ACS_CONNECTION_STRING'),
      },
      settings: {
        defaultFrom: env('EMAIL_FROM'),
        defaultReplyTo: env('EMAIL_FROM'),
      },
    },
  },
});

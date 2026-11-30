export const CARD_SANDBOX_TEST_CARDS = [
  { scenario: 'Frictionless success, no device data', pan: '4012000300000005', otp: 'Not required' },
  { scenario: 'Challenge success, no device data', pan: '4012000300000062', otp: '1234' },
  { scenario: 'Frictionless success, with device data', pan: '4012000300000021', otp: 'Not required' },
  { scenario: 'Challenge success, with device data', pan: '4012000300000088', otp: '1234' },
  { scenario: 'Challenge authentication failure', pan: '4012000300000070', otp: '1234' },
  { scenario: 'Frictionless authentication failure', pan: '4012000300000013', otp: 'Not required' },
] as const;

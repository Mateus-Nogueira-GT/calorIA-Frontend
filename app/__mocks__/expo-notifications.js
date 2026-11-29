// Mock do expo-notifications para Jest — sem chamadas reais a Expo, Apple ou Google.
const responseListeners = [];
let lastResponse = null;

module.exports = {
  AndroidImportance: {
    UNKNOWN: 0,
    UNSPECIFIED: 1,
    NONE: 2,
    MIN: 3,
    LOW: 4,
    DEFAULT: 5,
    HIGH: 6,
    MAX: 7,
  },
  getPermissionsAsync: jest.fn(() =>
    Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true, expires: 'never' }),
  ),
  requestPermissionsAsync: jest.fn(() =>
    Promise.resolve({ granted: false, status: 'denied', canAskAgain: false, expires: 'never' }),
  ),
  getExpoPushTokenAsync: jest.fn(() =>
    Promise.resolve({ type: 'expo', data: 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]' }),
  ),
  setNotificationChannelAsync: jest.fn(() => Promise.resolve(null)),
  setNotificationHandler: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn((listener) => {
    responseListeners.push(listener);
    return {
      remove: jest.fn(() => {
        const idx = responseListeners.indexOf(listener);
        if (idx >= 0) responseListeners.splice(idx, 1);
      }),
    };
  }),
  getLastNotificationResponse: jest.fn(() => lastResponse),
  getLastNotificationResponseAsync: jest.fn(() => Promise.resolve(lastResponse)),
  clearLastNotificationResponse: jest.fn(() => {
    lastResponse = null;
  }),
  clearLastNotificationResponseAsync: jest.fn(() => {
    lastResponse = null;
    return Promise.resolve();
  }),
  __emitResponse(response) {
    lastResponse = response;
    for (const listener of [...responseListeners]) {
      listener(response);
    }
  },
  __setLastResponse(response) {
    lastResponse = response;
  },
  __reset() {
    responseListeners.length = 0;
    lastResponse = null;
  },
};

import { registerRootComponent } from 'expo';
import { LogBox } from 'react-native';

// The monorepo's barrel exports currently produce stable Metro require-cycle warnings.
// They are noisy in Expo Go and cover the bottom navigation, while runtime errors still surface.
LogBox.ignoreLogs(['Require cycle:']);

import './src/backgroundTasks';
import App from './src/App';
registerRootComponent(App);

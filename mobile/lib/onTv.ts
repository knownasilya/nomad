import { Platform } from 'react-native'

// The app on an Android TV or Google TV (ADR-0065), where it shows TV mode in place of the browser.
export const ON_TV: boolean = Platform.OS === 'android' && Platform.isTV

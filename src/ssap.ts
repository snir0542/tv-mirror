// LG webOS control protocol (SSAP): JSON text over a WebSocket on port 3000.
// The phone registers (the TV asks "allow this device?" the first time), then opens a
// URL in the TV's browser and clicks through the pointer socket to go full screen.
//
// The registration manifest below is from PyWebOSTV (pywebostv/connection.py),
// MIT License, Copyright (c) 2017 Srivatsan Iyer — https://github.com/supersaiyanmode/PyWebOSTV

import { jsonQuote, jsonText } from 'uni'

export interface SsapReply {
  /** 'prompt' | 'registered' | 'response' | 'error' | 'other' */
  kind: string
  id: string
  clientKey: string
  socketPath: string
  message: string
}

const SIGNATURE =
  'eyJhbGdvcml0aG0iOiJSU0EtU0hBMjU2Iiwia2V5SWQiOiJ0ZXN0LXNpZ25pbm' +
  'ctY2VydCIsInNpZ25hdHVyZVZlcnNpb24iOjF9.hrVRgjCwXVvE2OOSpDZ58hR' +
  '+59aFNwYDyjQgKk3auukd7pcegmE2CzPCa0bJ0ZsRAcKkCTJrWo5iDzNhMBWRy' +
  'aMOv5zWSrthlf7G128qvIlpMT0YNY+n/FaOHE73uLrS/g7swl3/qH/BGFG2Hu4' +
  'RlL48eb3lLKqTt2xKHdCs6Cd4RMfJPYnzgvI4BNrFUKsjkcu+WD4OO2A27Pq1n' +
  '50cMchmcaXadJhGrOqH5YmHdOCj5NSHzJYrsW0HPlpuAx/ECMeIZYDh6RMqaFM' +
  '2DXzdKX9NmmyqzJ3o/0lkk/N97gfVRLW5hA29yeAwaCViZNCP8iC9aO0q9fQoj' +
  'oa7NQnAtw=='

const PERMISSIONS: string[] = [
  'LAUNCH', 'LAUNCH_WEBAPP', 'APP_TO_APP', 'CLOSE', 'TEST_OPEN', 'TEST_PROTECTED', 'CONTROL_AUDIO', 'CONTROL_DISPLAY',
  'CONTROL_INPUT_JOYSTICK', 'CONTROL_INPUT_MEDIA_RECORDING', 'CONTROL_INPUT_MEDIA_PLAYBACK', 'CONTROL_INPUT_TV',
  'CONTROL_POWER', 'READ_APP_STATUS', 'READ_CURRENT_CHANNEL', 'READ_INPUT_DEVICE_LIST', 'READ_NETWORK_STATE',
  'READ_RUNNING_APPS', 'READ_TV_CHANNEL_LIST', 'WRITE_NOTIFICATION_TOAST', 'READ_POWER_STATE', 'READ_COUNTRY_INFO',
  'READ_SETTINGS', 'CONTROL_TV_SCREEN', 'CONTROL_TV_STANBY', 'CONTROL_FAVORITE_GROUP', 'CONTROL_USER_INFO',
  'CHECK_BLUETOOTH_DEVICE', 'CONTROL_BLUETOOTH', 'CONTROL_TIMER_INFO', 'STB_INTERNAL_CONNECTION', 'CONTROL_RECORDING',
  'READ_RECORDING_STATE', 'WRITE_RECORDING_LIST', 'READ_RECORDING_LIST', 'READ_RECORDING_SCHEDULE',
  'WRITE_RECORDING_SCHEDULE', 'READ_STORAGE_DEVICE_LIST', 'READ_TV_PROGRAM_INFO', 'CONTROL_BOX_CHANNEL',
  'READ_TV_ACR_AUTH_TOKEN', 'READ_TV_CONTENT_STATE', 'READ_TV_CURRENT_TIME', 'ADD_LAUNCHER_CHANNEL', 'SET_CHANNEL_SKIP',
  'RELEASE_CHANNEL_SKIP', 'CONTROL_CHANNEL_BLOCK', 'DELETE_SELECT_CHANNEL', 'CONTROL_CHANNEL_GROUP', 'SCAN_TV_CHANNELS',
  'CONTROL_TV_POWER', 'CONTROL_WOL',
]

const SIGNED_PERMISSIONS: string[] = [
  'TEST_SECURE', 'CONTROL_INPUT_TEXT', 'CONTROL_MOUSE_AND_KEYBOARD', 'READ_INSTALLED_APPS', 'READ_LGE_SDX',
  'READ_NOTIFICATIONS', 'SEARCH', 'WRITE_SETTINGS', 'WRITE_NOTIFICATION_ALERT', 'CONTROL_POWER', 'READ_CURRENT_CHANNEL',
  'READ_RUNNING_APPS', 'READ_UPDATE_INFO', 'UPDATE_FROM_REMOTE_APP', 'READ_LGE_TV_INPUT_EVENTS', 'READ_TV_CURRENT_TIME',
]

function jsonList(items: string[]): string {
  return '[' + items.map((x) => jsonQuote(x)).join(',') + ']'
}

function manifest(): string {
  const signed =
    '{"appId":"com.lge.test","created":"20140509",' +
    '"localizedAppNames":{"":"LG Remote App","ko-KR":"리모컨 앱","zxx-XX":"ЛГ Rэмotэ AПП"},' +
    '"localizedVendorNames":{"":"LG Electronics"},' +
    `"permissions":${jsonList(SIGNED_PERMISSIONS)},"serial":"2f930e2d2cfe083771f68e4fe7bb07","vendorId":"com.lge"}`
  return (
    `{"appVersion":"1.1","manifestVersion":1,"permissions":${jsonList(PERMISSIONS)},` +
    `"signatures":[{"signature":${jsonQuote(SIGNATURE)},"signatureVersion":1}],"signed":${signed}}`
  )
}

/** The register message; with a saved client-key the TV does not ask again. */
export function registerMessage(clientKey: string | null): string {
  const key = clientKey !== null ? `"client-key":${jsonQuote(clientKey)},` : ''
  return `{"type":"register","id":"register_0","payload":{"forcePairing":false,"pairingType":"PROMPT",${key}"manifest":${manifest()}}}`
}

export function requestMessage(id: string, uri: string, payloadJson: string): string {
  return `{"type":"request","id":${jsonQuote(id)},"uri":${jsonQuote(uri)},"payload":${payloadJson}}`
}

/** Opens a URL in the TV's web browser. */
export function openUrlMessage(id: string, url: string): string {
  return requestMessage(id, 'ssap://system.launcher/open', `{"target":${jsonQuote(url)}}`)
}

/** Asks for the pointer socket (a second WebSocket that moves and clicks the TV's pointer). */
export function pointerSocketMessage(id: string): string {
  return requestMessage(id, 'ssap://com.webos.service.networkinput/getPointerInputSocket', '{}')
}

/** A click on the pointer socket; the page sees it as keydown 13, a user gesture. */
export function clickText(): string {
  return 'type:click\n\n'
}

export function parseSsap(text: string): SsapReply {
  const type = jsonText(text, 'type')
  const id = jsonText(text, 'id')
  let reply: SsapReply = { kind: 'other', id: id !== null ? id : '', clientKey: '', socketPath: '', message: '' }
  if (type === 'registered') {
    const key = jsonText(text, 'payload.client-key')
    reply.kind = 'registered'
    reply.clientKey = key !== null ? key : ''
  } else if (type === 'response' && jsonText(text, 'payload.pairingType') === 'PROMPT') {
    reply.kind = 'prompt'
  } else if (type === 'response') {
    const path = jsonText(text, 'payload.socketPath')
    reply.kind = 'response'
    reply.socketPath = path !== null ? path : ''
  } else if (type === 'error') {
    const message = jsonText(text, 'error')
    reply.kind = 'error'
    reply.message = message !== null ? message : 'error'
  }
  return reply
}

/** The host, port and path of a ws:// URL, e.g. the pointer socket path the TV returns. */
export function wsTarget(url: string): string[] {
  const rest = url.startsWith('ws://') ? url.slice(5) : url
  const slash = rest.indexOf('/')
  const hostPort = slash < 0 ? rest : rest.slice(0, slash)
  const path = slash < 0 ? '/' : rest.slice(slash)
  const colon = hostPort.indexOf(':')
  if (colon < 0) {
    return [hostPort, '80', path]
  }
  return [hostPort.slice(0, colon), hostPort.slice(colon + 1), path]
}

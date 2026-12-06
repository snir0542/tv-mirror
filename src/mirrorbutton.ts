// Platform contract: the button that starts mirroring.
//   iOS: the system broadcast picker (ReplayKit), which starts the broadcast extension.
//   Android: asks for screen capture, then starts the capture service.
import type { UniElement } from 'uni'

export declare function MirrorButton(): UniElement

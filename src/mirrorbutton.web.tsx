// Preview stand-in: the real button starts the phone's screen capture.
import { Button } from 'uni'

export function MirrorButton() {
  return (
    <Button kind="primary" onPress={() => console.log('[tvmirror] preview: mirroring starts on the phone')}>
      התחלת שיקוף (בטלפון)
    </Button>
  )
}

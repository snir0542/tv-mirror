// The TV Mirror screen, written once in Uni. `uni build ios` turns it into SwiftUI and
// `uni build android` into Jetpack Compose; the preview runs it in the browser.

import { Column, Text, useState } from 'uni'

export function MirrorScreen() {
  const [status, setStatus] = useState<string>('')

  return (
    <Column spacing={24} padding={16} grow>
      <Text style="title">TV Mirror</Text>
      <Text>{status}</Text>
    </Column>
  )
}

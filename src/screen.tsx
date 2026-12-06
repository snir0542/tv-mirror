// The TV Mirror screen, written once in Uni. `uni build ios` turns it into SwiftUI and
// `uni build android` into Jetpack Compose; the preview runs it in the browser.

import { Button, Column, Text, useState } from 'uni'
import { findTvs, tvsText } from './discovery'
import { MirrorButton } from './mirrorbutton'

export function MirrorScreen() {
  const [status, setStatus] = useState<string>('')
  const [searching, setSearching] = useState<boolean>(false)

  return (
    <Column spacing={20} padding={24} grow>
      <Text style="title">TV Mirror</Text>
      <Text style="caption">משקפים את מסך הטלפון לטלוויזיה בדפדפן שלה</Text>
      <Button
        kind="primary"
        disabled={searching}
        onPress={() => {
          setSearching(true)
          setStatus('מחפש טלוויזיות ברשת...')
          findTvs([], 2, (tvs) => {
            setSearching(false)
            setStatus(tvsText(tvs))
          })
        }}
      >
        חיפוש טלוויזיות
      </Button>
      <Text>{status}</Text>
      <MirrorButton />
      <Text style="caption">בפעם הראשונה הטלוויזיה תשאל אם לאפשר את הטלפון: אשרו בשלט.</Text>
    </Column>
  )
}

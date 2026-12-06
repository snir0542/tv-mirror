// Preview entry point. Not part of the iOS or Android build.
import { mountPreview } from 'uni/preview'
import { MirrorScreen } from './screen'

mountPreview(MirrorScreen, {
  name: 'TV Mirror',
  notes: 'Preview: TV search and mirroring run on the phone; here they are stand-ins.',
})

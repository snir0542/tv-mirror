import { kotlin } from 'uni'

kotlin`
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf

/** Set by MainActivity: ask for screen capture and start MirrorService, or stop it. */
var uniStartMirroring: () -> Unit = {}
var uniStopMirroring: () -> Unit = {}

/** True while MirrorService runs; the service updates it. */
val uniMirroring = mutableStateOf(false)

@Composable
fun MirrorButton() {
    val on = uniMirroring.value
    Button(onClick = { if (on) uniStopMirroring() else uniStartMirroring() }) {
        Text(if (on) "עצירת השיקוף" else "התחלת שיקוף לטלוויזיה")
    }
}
`

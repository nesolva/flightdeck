// A desktop notification where there is no Flightdeck.app: `notify-send` on Linux, a toast through PowerShell on
// Windows. The text goes as an argument or in the environment, never into a command line that something parses.
import path from 'node:path';
import { run } from '../collect/run.mjs';
import { system32 } from './open.mjs';

// PowerShell's own registered id: Windows shows no toast for an app it does not know.
const TOAST = `
$ErrorActionPreference = 'Stop'
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$texts = $xml.GetElementsByTagName('text')
$texts.Item(0).InnerText = $env:FDECK_NOTE_TITLE
$texts.Item(1).InnerText = $env:FDECK_NOTE_BODY
if ($env:FDECK_NOTE_URL) {
  $xml.DocumentElement.SetAttribute('activationType', 'protocol')
  $xml.DocumentElement.SetAttribute('launch', $env:FDECK_NOTE_URL)
}
if ($env:FDECK_NOTE_SILENT) {
  $audio = $xml.CreateElement('audio')
  $audio.SetAttribute('silent', 'true')
  [void]$xml.DocumentElement.AppendChild($audio)
}
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
$toast.Tag = $env:FDECK_NOTE_ID
$toast.Group = 'flightdeck'
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show($toast)
`;

const plain = (value) => String(value ?? '').replace(/[\0-\x1f]+/g, ' ').trim();
// Some notification servers read the body as markup.
const markup = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// `note`: { id, title, subtitle, body, sound }. `url` is what a click opens, where the system can do that.
export function notifyCommand(note, { platform = process.platform, env = process.env, url = null } = {}) {
  const title = plain(note.title);
  const body = [note.subtitle, note.body].map(plain).filter(Boolean).join(' · ');
  if (platform === 'win32') {
    return {
      command: path.win32.join(path.win32.dirname(system32('x', env)), 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      args: ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', TOAST],
      env: {
        ...env, FDECK_NOTE_TITLE: title, FDECK_NOTE_BODY: body, FDECK_NOTE_ID: note.id, FDECK_NOTE_URL: url ?? '',
        FDECK_NOTE_SILENT: note.sound ? '' : '1',
      },
    };
  }
  return { command: 'notify-send', args: ['--app-name=Flightdeck', '--', title, markup(body)], env };
}

// True when it was shown. A desktop with no notifier is said once, in the log.
export function createNotifier({ log, runner = run, platform = process.platform, env = process.env, url = () => null }) {
  let said = false;
  return async (note) => {
    const { command, args, env: given } = notifyCommand(note, { platform, env, url: url(note) });
    const { code, missing } = await runner(command, args, { env: given });
    if (code === 0) {
      said = false;
      return true;
    }
    if (!said) log(`notify: not shown (${missing ? 'notify-send is not installed' : code ?? 'no exit code'})`);
    said = true;
    return false;
  };
}

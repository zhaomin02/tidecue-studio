from pathlib import Path
import shutil
import subprocess


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'public/assets/tidecue-icon.svg'


def main():
    cli = ROOT / 'node_modules/@tauri-apps/cli/tauri.js'
    if not cli.is_file():
        raise SystemExit('Run npm ci before regenerating the app icon.')
    output = ROOT / '.build/icon-export'
    output.mkdir(parents=True, exist_ok=True)
    command = ['node', str(cli), 'icon', str(SOURCE), '--output', str(output)]
    subprocess.run(command, cwd=ROOT, check=True)
    subprocess.run([*command, '--png', '512'], cwd=ROOT, check=True)
    shutil.copyfile(output / 'icon.ico', ROOT / 'src-tauri/icons/icon.ico')
    shutil.copyfile(output / '512x512.png', ROOT / 'docs/tidecue-icon.png')


if __name__ == '__main__':
    main()

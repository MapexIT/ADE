/** SM-24: what belongs to one kind of shell. The format is explained in `catalogue.ts`. */

/** bash, zsh and fish, with the GNU tools of Linux and Git Bash. */
export const UNIX = String.raw`
ls [path…] | List files
  -l | One per line, with size, owner and date
  -a --all | Also hidden files
  -A --almost-all | Also hidden files, without . and ..
  -h --human-readable | Sizes such as 2M, with -l
  -t | Newest first
  -S | Biggest first
  -r --reverse | The other way round
  -R --recursive | Also what is in folders
  -d --directory | The folder itself, not what is in it
  -1 | One name per line

cd [folder] | Go to a folder; without one, to your home folder
  - | The folder you were in before

pwd | The folder you are in

cat [file…] | Print files
  -n --number | With line numbers
  -A --show-all | Show tabs and line ends

less [file] | Read a file page by page; q leaves
  -N | With line numbers
  -S | Do not wrap long lines
  -R | Keep colours
  +F | Follow the end of the file

head [file…] | The beginning of files
  -n --lines <number> | This many lines
  -c --bytes <number> | This many bytes

tail [file…] | The end of files
  -n --lines <number> | This many lines; +5 starts at line 5
  -f --follow | Go on as the file grows
  -F | The same, also when the file is replaced

cp <from…> <to> | Copy files
  -r -R --recursive | Folders too
  -a --archive | Everything as it is: folders, links, times, permissions
  -i --interactive | Ask before overwriting
  -n --no-clobber | Never overwrite
  -u --update | Only when newer
  -v --verbose | Say what is copied

mv <from…> <to> | Move or rename files
  -i --interactive | Ask before overwriting
  -n --no-clobber | Never overwrite
  -f --force | Never ask
  -v --verbose | Say what is moved

rm <path…> | Delete files for good; there is no bin to get them back from
  -r -R --recursive | Folders and everything in them
  -f --force | Never ask, no error for missing files
  -i | Ask before each
  -v --verbose | Say what is deleted
  -d --dir | Empty folders

mkdir <folder…> | Make folders
  -p --parents | Also the folders above; no error when it exists
  -v --verbose | Say what is made

rmdir <folder…> | Remove empty folders

touch <file…> | Make an empty file, or set its time to now

ln <target> [name] | Make a link to a file
  -s --symbolic | A symbolic link, the usual kind
  -f --force | Replace what is there

chmod <mode> <path…> | Change who may read, write and run a file
  -R --recursive | Folders and everything in them
  -v --verbose | Say what changes

chown <owner[:group]> <path…> | Change who owns a file
  -R --recursive | Folders and everything in them

find [path…] [tests…] | Find files in a folder and below
  -name <pattern> | With this name, for example '*.ts'
  -iname <pattern> | The same; capitals do not matter
  -type <type> | f for files, d for folders, l for links
  -size <size> | Bigger than +10M or smaller than -10k
  -mtime <days> | Changed more than +7 or less than -7 days ago
  -maxdepth <number> | At most this many folders deep
  -path <pattern> | With this path
  -not | The opposite of what follows
  -empty | Empty files and folders
  -exec <command…> | Run a command; {} is the file, end with \; or +
  -delete | Delete what is found

grep <pattern> [file…] | Find lines with a text
  -i --ignore-case | Capitals do not matter
  -r --recursive | In every file of a folder
  -n --line-number | With line numbers
  -l --files-with-matches | Only the names of files
  -v --invert-match | Lines without it
  -c --count | How many lines
  -w --word-regexp | Whole words
  -o --only-matching | Only the part that matches
  -E --extended-regexp | Extended patterns
  -F --fixed-strings | Plain text, not a pattern
  -q --quiet | Print nothing, only succeed or fail
  -A --after-context <lines> | Lines after
  -B --before-context <lines> | Lines before
  -C --context <lines> | Lines around
  --include <glob> | Only these files
  --exclude-dir <name> | Skip this folder

sed <script> [file…] | Change text line by line
  -i --in-place [suffix] | Change the file itself
  -n --quiet | Print only what the script prints
  -e --expression <script> | One more script
  -E --regexp-extended | Extended patterns

awk <program> [file…] | Work with columns of text
  -F <separator> | What is between columns
  -v <name=value> | Set a variable

sort [file…] | Sort lines
  -n --numeric-sort | As numbers
  -h --human-numeric-sort | As sizes such as 2M
  -r --reverse | The other way round
  -u --unique | Without repeats
  -k --key <column> | By this column
  -t --field-separator <character> | What is between columns

uniq [file] | Join repeated lines that follow each other
  -c --count | With how often
  -d --repeated | Only repeated ones

wc [file…] | Count lines, words and bytes
  -l --lines | Lines
  -w --words | Words
  -c --bytes | Bytes

cut [file…] | Take columns out of lines
  -d --delimiter <character> | What is between columns
  -f --fields <list> | Which columns, for example 1,3
  -c --characters <list> | Which characters

tr <set> [set] | Replace or delete characters
  -d --delete | Delete them
  -s --squeeze-repeats | Several in a row become one

xargs [command…] | Run a command with what comes in as arguments
  -n --max-args <number> | This many at a time
  -I <text> | Put the argument where this text is
  -P --max-procs <number> | How many at once
  -0 --null | Arguments end with a zero byte, as from find -print0
  -r --no-run-if-empty | Not when nothing comes in

tee [file…] | Print and save at once
  -a --append | At the end of the file

echo [text…] | Print text
  -n | Without a new line
  -e | Read \n and \t as new line and tab

export [name=value…] | Set a variable for programs started from here

source <file> | Run a file in this shell

alias [name=value] | A short name for a command

which <command…> | Where a program is
  -a | Every place

man <command> | The manual of a command; q leaves
  -k <word> | Search every manual

history [number] | Commands you ran before
  -c | Forget them

ps | Running programs
  aux | Every program with its use of memory and processor
  -e | Every program
  -f | With more about each

kill <pid…> | Stop a program by its number
  -9 | At once, without letting it clean up
  -15 | Ask it to stop (the default)
  -l | Every signal

pkill <pattern> | Stop programs by name
  -f | Look at the whole command line
  -9 | At once, without letting it clean up

top | Programs that use the most, live; q leaves

df [path…] | Free space on disks
  -h --human-readable | Sizes such as 2G

du [path…] | How much space folders take
  -h --human-readable | Sizes such as 2G
  -s --summarize | Only the total
  -d --max-depth <number> | At most this many folders deep

free | Free memory
  -h --human | Sizes such as 2G

sudo <command…> | Run a command as administrator
  -u --user <user> | As this user
  -i --login | A shell as administrator
  -k --reset-timestamp | Ask for the password next time

apt <command> | Programs on Debian and Ubuntu
  > update | Get the list of newest versions
  > upgrade | Install them
    -y --yes | Without asking
  > install <package…> | Install programs
    -y --yes | Without asking
  > remove <package…> | Remove programs
  > search <text> | Find one
  > list | Every program
    --installed | Only what is installed
  > autoremove | Remove what nothing needs

systemctl <command> | Services on Linux
  --user | Your own services
  > status [service] | How it is doing
  > start <service…> | Start it
  > stop <service…> | Stop it
  > restart <service…> | Stop and start it
  > enable <service…> | Start it with the computer
    --now | And start it now
  > disable <service…> | Do not start it with the computer
  > daemon-reload | Read changed service files

journalctl | Messages of services on Linux
  -u --unit <service> | Of this service
  -f --follow | Go on as they come
  -n --lines <number> | Only the last ones
  -b --boot | Since the computer started
  --since <time> | Only newer

rsync <from…> <to> | Copy folders, only what changed
  -a --archive | Everything as it is: folders, links, times, permissions
  -v --verbose | Name every file
  -z --compress | Compress on the way
  -P | Show progress and go on after a break
  -n --dry-run | Show what would be copied
  --delete | Delete what is no longer at the source
  --exclude <pattern> | Leave these out

wget <url…> | Download files
  -O --output-document <file> | Save to this file
  -c --continue | Go on with a download
  -q --quiet | Print nothing
  -r --recursive | Also what the page links to

zip <archive> <path…> | Pack files
  -r | Folders too
  -x <pattern> | Leave these out

unzip <archive> | Unpack files
  -d <folder> | To this folder
  -l | Only list what is in it
  -o | Overwrite without asking

diff <file> <file> | Compare files
  -u --unified | With lines around, as Git shows it
  -r --recursive | Folders
  -q --brief | Only whether they differ

tmux [command] | Several terminals in one, which go on when you leave
  > new,new-session | Start one
    -s <name> | Name it
  > attach,a | Go back to one
    -t <name> | This one
  > ls | Every one
  > kill-session | End one
    -t <name> | This one

vim [file…] | Text editor; :q leaves, :wq saves first

nano [file] | Text editor; Ctrl X leaves

clear | Empty the screen

exit [code] | Close this shell
`;

/** Windows PowerShell and PowerShell 7. `=` lines are the short names PowerShell gives a command. */
export const POWERSHELL = String.raw`
Get-ChildItem [-Path] | List files and folders
  -Path <path> | Where
  -Filter <filter> | Only these names, for example *.ts
  -Recurse | Also what is in folders
  -Depth <number> | At most this many folders deep
  -Force | Also hidden files
  -File | Only files
  -Directory | Only folders
  -Name | Only the names
  -Include <pattern> | Only these names, with -Recurse
  -Exclude <pattern> | Leave these names out
=ls dir gci

Set-Location [-Path] | Go to a folder
  -Path <path> | Which one; - goes back
=cd sl chdir

Get-Location | The folder you are in
=pwd gl

Get-Content [-Path] | Print a file
  -Path <path> | Which file
  -Tail <number> | Only the last lines
  -TotalCount <number> | Only the first lines
  -Wait | Go on as the file grows
  -Raw | As one text instead of lines
  -Encoding <name> | How it is stored, for example utf8
=cat gc type

Set-Content [-Path] [-Value] | Write a file; what was in it is lost
  -Path <path> | Which file
  -Value <text> | What to write
  -Encoding <name> | How it is stored, for example utf8
  -NoNewline | Without a new line at the end

Add-Content [-Path] [-Value] | Write at the end of a file
  -Path <path> | Which file
  -Value <text> | What to write
=ac

Copy-Item [-Path] [-Destination] | Copy files and folders
  -Path <path> | What
  -Destination <path> | Where to
  -Recurse | Everything in folders
  -Force | Also over files that are read-only
=cp copy cpi

Move-Item [-Path] [-Destination] | Move files and folders
  -Path <path> | What
  -Destination <path> | Where to
  -Force | Over what is there
=mv move mi

Rename-Item [-Path] [-NewName] | Rename a file or folder
  -Path <path> | What
  -NewName <name> | The new name
=ren rni

Remove-Item [-Path] | Delete files for good; they do not go to the Recycle Bin
  -Path <path> | What
  -Recurse | Folders and everything in them
  -Force | Also hidden and read-only files
  -Confirm | Ask before each
  -WhatIf | Show what would be deleted
=rm del rd rmdir ri erase

New-Item [-Path] | Make a file or folder
  -Path <path> | Where
  -ItemType <type> | File, Directory or SymbolicLink
  -Value <text> | What is in it
  -Force | Also the folders above; overwrites a file
=ni

mkdir <path> | Make a folder, and the ones above it
=md

Test-Path [-Path] | Whether a path exists
  -Path <path> | Which one
  -PathType <type> | Leaf for a file, Container for a folder

Select-String [-Pattern] [-Path] | Find lines with a text
  -Pattern <pattern> | What to look for
  -Path <path> | In which files
  -SimpleMatch | Plain text, not a pattern
  -CaseSensitive | Capitals matter
  -NotMatch | Lines without it
  -Context <lines> | Lines around
  -List | Only the first in each file
=sls

Where-Object [-FilterScript] | Keep only what matches
  -FilterScript <script> | For example { $_.Length -gt 1MB }
=where ?

ForEach-Object [-Process] | Do something with each
  -Process <script> | For example { $_.Name }
  -Parallel <script> | Several at once, in PowerShell 7
=foreach %

Select-Object [-Property] | Choose properties or a number of results
  -Property <names> | Which properties
  -First <number> | Only the first
  -Last <number> | Only the last
  -Skip <number> | Leave the first out
  -ExpandProperty <name> | Only the value of one property
  -Unique | Without repeats
=select

Sort-Object [-Property] | Sort
  -Property <name> | By what
  -Descending | Biggest or newest first
  -Unique | Without repeats
=sort

Group-Object [-Property] | Put the same ones together and count them
  -Property <name> | By what
=group

Measure-Object [-Property] | Count, add up and average
  -Property <name> | Of what
  -Sum | The total
  -Average | The average
  -Line | Count lines
=measure

Format-Table [-Property] | Show as a table
  -Property <names> | Which columns
  -AutoSize | As wide as needed
  -Wrap | Wrap long text
=ft

Format-List [-Property] | Show one property per line
  -Property <names> | Which ones; * for all
=fl

Out-File [-FilePath] | Write what comes in to a file
  -FilePath <path> | Which file
  -Append | At the end
  -Encoding <name> | How it is stored, for example utf8

Tee-Object [-FilePath] | Show and save at once
  -FilePath <path> | Which file
  -Append | At the end
=tee

ConvertTo-Json | Turn objects into JSON
  -Depth <number> | How deep; the default is 2
  -Compress | On one line

ConvertFrom-Json | Turn JSON into objects

Import-Csv [-Path] | Read a CSV file as objects
  -Path <path> | Which file
  -Delimiter <character> | What is between columns
=ipcsv

Export-Csv [-Path] | Write objects to a CSV file
  -Path <path> | Which file
  -NoTypeInformation | Without a line about the type
=epcsv

Get-Process [-Name] | Running programs
  -Name <name> | Only these
  -Id <number> | Only this one
=ps gps

Stop-Process [-Id] | Stop a program
  -Id <number> | By its number
  -Name <name> | By its name
  -Force | Without asking
=kill spps

Start-Process [-FilePath] | Start a program
  -FilePath <path> | Which one
  -ArgumentList <arguments> | What to give it
  -Verb <verb> | RunAs starts it as administrator
  -Wait | Wait until it ends
  -NoNewWindow | In this terminal
  -WorkingDirectory <path> | In this folder
=start saps

Get-Service [-Name] | Services of Windows
  -Name <name> | Only these
=gsv

Start-Service [-Name] | Start a service

Stop-Service [-Name] | Stop a service

Restart-Service [-Name] | Stop and start a service

Invoke-WebRequest [-Uri] | Call a web address
  -Uri <url> | Which one
  -Method <method> | Get, Post, Put, Patch or Delete
  -Headers <table> | For example @{ Accept = 'application/json' }
  -Body <data> | What to send
  -ContentType <type> | What kind it is
  -OutFile <path> | Save to this file
  -UseBasicParsing | Without Internet Explorer, in Windows PowerShell
=iwr curl wget

Invoke-RestMethod [-Uri] | Call a web service and read its answer
  -Uri <url> | Which one
  -Method <method> | Get, Post, Put, Patch or Delete
  -Headers <table> | For example @{ Accept = 'application/json' }
  -Body <data> | What to send
  -ContentType <type> | What kind it is
=irm

Get-Help [-Name] | How a command works
  -Name <command> | Which one
  -Examples | Only examples
  -Full | Everything
  -Online | In the browser
=help man

Get-Command [-Name] | Find commands
  -Name <name> | With this name; * stands for anything
  -Module <name> | Of this module
=gcm

Get-Member | What an object can do
=gm

Get-History | Commands you ran before
=history h ghy

Get-NetTCPConnection | Open network connections
  -LocalPort <port> | On this port
  -State <state> | For example Listen

Compress-Archive [-Path] [-DestinationPath] | Pack files as a zip
  -Path <path> | What
  -DestinationPath <path> | The zip
  -Force | Over what is there
  -Update | Change an existing zip

Expand-Archive [-Path] [-DestinationPath] | Unpack a zip
  -Path <path> | The zip
  -DestinationPath <path> | Where to
  -Force | Over what is there

Get-FileHash [-Path] | A file's fingerprint
  -Algorithm <name> | For example SHA256

Set-ExecutionPolicy [-ExecutionPolicy] | Which scripts may run
  -ExecutionPolicy <policy> | For example RemoteSigned
  -Scope <scope> | For example CurrentUser

Install-Module [-Name] | Install a module
  -Name <name> | Which one
  -Scope <scope> | CurrentUser needs no administrator
  -Force | Without asking

Write-Output [text] | Print text
=echo write

Write-Host [text] | Print text on the screen only
  -ForegroundColor <colour> | In this colour

Clear-Host | Empty the screen
=cls clear

exit [code] | Close this shell
`;

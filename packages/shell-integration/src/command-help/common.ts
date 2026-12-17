/** SM-24: programs that work the same in every shell. The format is explained in `catalogue.ts`. */
export const COMMON = String.raw`
git <command> | Version control: keeps the history of a folder's files
  -C <path> | Run as if Git was started in this folder
  -c <name=value> | Use this setting for this command only
  --no-pager | Print everything at once instead of page by page
  --version | Show the version
  > add [path…] | Stage changes, so the next commit holds them
    -A --all | Stage everything, deleted files too
    -p --patch | Choose part by part what to stage
    -u --update | Only files Git already follows
    -n --dry-run | Show what would be staged
    -f --force | Also files that are ignored
  > branch [name] | List, create or delete branches
    -a --all | Also branches of remotes
    -r --remotes | Only branches of remotes
    -d --delete | Delete a branch that is merged
    -D | Delete a branch even when its work is not merged
    -m --move | Rename a branch
    -v --verbose | Show the last commit and the upstream of each
    -u --set-upstream-to <upstream> | Set which remote branch it follows
    --show-current | Print the name of the current branch
    --merged [commit] | Only branches whose work is already in
    --sort <key> | Order, for example -committerdate
  > checkout [branch] [path…] | Switch branches, or put files back to an earlier state
    -b <branch> | Create a branch and switch to it
    -B <branch> | Create or reset a branch and switch to it
    -f --force | Throw away changes that are in the way
    -t --track | Follow the remote branch it starts from
    -- <path…> | Put these files back as they were staged
  > switch <branch> | Switch to another branch
    -c --create <branch> | Create it first
    -d --detach | Look at a commit without a branch
    --discard-changes | Throw away changes that are in the way
    - | The branch you were on before
  > restore <path…> | Put files back; their changes are lost
    -S --staged | Unstage, keeping the changes in the files
    -W --worktree | Change the files themselves (the default)
    -s --source <commit> | Take them from this commit
    -p --patch | Choose part by part
  > commit | Save what is staged as a new commit
    -m --message <text> | The message, without opening an editor
    -a --all | Stage changed and deleted files first
    -v --verbose | Show the changes under the message
    --amend | Replace the last commit with this one
    --no-edit | Keep the message of the commit being replaced
    --fixup <commit> | Mark it as a correction of an earlier commit
    --allow-empty | Even when nothing changed
    -s --signoff | Add a Signed-off-by line
    -n --no-verify | Skip the commit hooks
  > status [path…] | What is changed, staged and not followed yet
    -s --short | One short line per file
    -b --branch | Also the branch, in the short form
    --ignored | Also ignored files
  > diff [commit] [path…] | Changes, line by line
    --staged --cached | What is staged, against the last commit
    --stat | Only how many lines changed per file
    --name-only | Only the names of changed files
    --word-diff | Word by word
    -w --ignore-all-space | Leave out changes in spaces
  > log [range] [path…] | The history of commits
    --oneline | One line per commit
    --graph | Draw how branches split and merge
    --all | Every branch, not only this one
    -n --max-count <number> | At most this many commits
    -p --patch | With the changes of each
    --stat | With the files each one changed
    --author <text> | Only commits by this person
    --since <date> | Only newer, for example 2.weeks
    --grep <text> | Only commits whose message holds this
    -S <text> | Only commits that added or removed this text
    --follow | Follow one file through renames
  > show [commit] | One commit and its changes
    --stat | Only the files it changed
    --name-only | Only their names
  > pull [remote] [branch] | Fetch, then bring the remote's commits into this branch
    --rebase | Put your commits on top instead of merging
    --ff-only | Only when no merge is needed
    --autostash | Set changes aside first and put them back
  > push [remote] [branch] | Send commits to a remote
    -u --set-upstream | Follow the remote branch from now on
    -f --force | Overwrite the remote branch; others' commits can be lost
    --force-with-lease | Overwrite only when nobody else pushed since
    --tags | Also every tag
    -d --delete | Delete the branch on the remote
    -n --dry-run | Show what would be sent
  > fetch [remote] | Get new commits without changing your files
    --all | From every remote
    -p --prune | Forget remote branches that are gone
    -t --tags | Also every tag
    --depth <number> | Only this many commits back
  > merge <branch> | Bring another branch's work into this one
    --no-ff | Always make a merge commit
    --ff-only | Only when no merge commit is needed
    --squash | As one set of staged changes, without a commit
    --abort | Stop a merge with conflicts and go back
    --continue | Finish after solving conflicts
  > rebase [upstream] | Put your commits on top of another branch
    -i --interactive | Choose, reorder, edit or join commits
    --onto <newbase> | Put them on this commit instead
    --continue | Go on after solving conflicts
    --abort | Stop and go back to before
    --skip | Leave out the commit with the conflict
    --autostash | Set changes aside first and put them back
    --autosquash | Put fixup commits where they belong
  > reset [commit] [path…] | Move the branch to a commit, or unstage files
    --soft | Keep everything staged
    --mixed | Keep the changes, unstaged (the default)
    --hard | Throw the changes away for good
  > revert <commit> | Undo a commit with a new one
    -m --mainline <number> | Which parent to keep, for a merge commit
    -n --no-commit | Only stage the undo
    --no-edit | Keep the suggested message
  > cherry-pick <commit…> | Copy commits onto this branch
    -x | Note in the message where it came from
    -n --no-commit | Only stage the changes
    --continue | Go on after solving conflicts
    --abort | Stop and go back
  > stash | Set changes aside for later
    > push [path…] | Set changes aside
      -m --message <text> | Name it
      -u --include-untracked | Also new files
      -k --keep-index | Leave what is staged in place
    > pop [stash] | Put the last one back and forget it
    > apply [stash] | Put it back and keep it
    > list | What is set aside
    > show [stash] | What is in it
      -p --patch | Line by line
    > drop [stash] | Throw one away
    > clear | Throw all of them away
  > clone <url> [folder] | Copy a repository to this computer
    --depth <number> | Only this many commits back
    -b --branch <name> | Start on this branch
    --recurse-submodules | Also the repositories inside it
    --bare | Only the history, without the files
  > init [folder] | Start a repository here
    -b --initial-branch <name> | The name of the first branch
    --bare | Only the history, without files
  > remote | The repositories this one talks to
    -v --verbose | With their addresses
    > add <name> <url> | Add one
    > remove,rm <name> | Forget one
    > rename <old> <new> | Rename one
    > set-url <name> <url> | Change its address
    > show <name> | What is known about it
    > prune <name> | Forget branches that are gone there
  > worktree | More than one branch checked out at once, each in its folder
    > add <path> [branch] | Check a branch out in a new folder
      -b <branch> | Create the branch first
      --detach | Without a branch
    > list | Every worktree
    > remove <path> | Delete a worktree's folder
      -f --force | Even with changes in it
    > prune | Forget worktrees whose folder is gone
  > tag [name] [commit] | List, create or delete tags
    -a --annotate | With a message, an author and a date
    -m --message <text> | The message
    -d --delete | Delete a tag here
    -l --list [pattern] | Only tags that match
  > blame <file> | Who last changed each line
    -L <from,to> | Only these lines
    -w | Leave out changes in spaces
  > bisect | Find the commit that broke something, by halving
    > start [bad] [good] | Begin
    > good [commit] | This one works
    > bad [commit] | This one is broken
    > run <command…> | Let a command decide
    > reset | Stop and go back
  > clean [path…] | Delete files Git does not follow
    -n --dry-run | Show what would go
    -f --force | Really delete
    -d | Also folders
    -x | Also ignored files
    -i --interactive | Ask about each
  > config [name] [value] | Read or change settings
    --global | For you, in every repository
    --local | For this repository
    -l --list | Every setting
    --show-origin | With the file each comes from
    --unset <name> | Remove a setting
  > reflog | Where the branch has been; finds lost commits
  > rm <path…> | Delete files and stage that
    --cached | Stop following them but keep the files
    -r | Folders too
  > mv <from> <to> | Move or rename a file and stage that
  > grep <pattern> [path…] | Search the files Git follows
    -n --line-number | With line numbers
    -i --ignore-case | Capitals do not matter
    -l --files-with-matches | Only the names of files
  > submodule | Repositories inside this one
    > update [path…] | Check out the commits this repository names
      --init | Set new ones up first
      --recursive | Also the ones inside them
    > add <url> [path] | Add one
    > status | Which commit each is on
  > describe [commit] | Name a commit after the nearest tag
    --tags | Any tag, not only annotated ones
  > rev-parse <name…> | Turn a name into a commit
    --show-toplevel | The top folder of the repository
    --abbrev-ref | As a short name
  > ls-files [path…] | The files Git follows
  > apply [patch…] | Apply a patch file
    --check | Only see whether it would work
  > archive <commit> | Pack the files of a commit
    -o --output <file> | The file to write

gh <command> | GitHub from the terminal
  -R --repo <owner/repo> | Another repository than this one
  --help | Show help
  --version | Show the version
  > auth | Your login
    > login | Sign in
      -s --scopes <scopes> | Ask for more access
    > status | Who is signed in
    > refresh | Change what the login may do
      -s --scopes <scopes> | Ask for more access
    > logout | Sign out
  > pr | Pull requests
    > create | Open one for this branch
      -t --title <text> | The title
      -b --body <text> | The description
      -f --fill | Title and description from the commits
      -d --draft | As a draft
      -B --base <branch> | The branch to merge into
      -r --reviewer <login> | Ask for a review
      -w --web | Go on in the browser
    > list | Open pull requests
      -s --state <state> | open, closed, merged or all
      -A --author <login> | By this person
      -L --limit <number> | At most this many
      --json <fields> | As JSON with these fields
    > view [number] | Read one
      -w --web | In the browser
      -c --comments | With the comments
    > checkout,co <number> | Get its branch
    > checks [number] | Its CI checks
      --watch | Until they are done
    > diff [number] | Its changes
      --name-only | Only the names of files
    > merge [number] | Merge it
      -s --squash | As one commit
      -m --merge | With a merge commit
      -r --rebase | On top of the base
      -d --delete-branch | Delete the branch after
      --auto | As soon as everything is green
    > review [number] | Review it
      -a --approve | Approve
      -r --request-changes | Ask for changes
      -c --comment | Only comment
      -b --body <text> | What to say
    > close <number> | Close it without merging
    > comment <number> | Comment on it
      -b --body <text> | What to say
    > edit <number> | Change it
    > ready [number] | A draft becomes ready for review
    > status | The ones that concern you
  > issue | Issues
    > create | Open one
      -t --title <text> | The title
      -b --body <text> | The description
      -l --label <name> | With a label
      -a --assignee <login> | For this person
    > list | Open issues
      -s --state <state> | open, closed or all
      -l --label <name> | With this label
      -a --assignee <login> | For this person
    > view <number> | Read one
      -c --comments | With the comments
      -w --web | In the browser
    > close <number> | Close it
    > comment <number> | Comment on it
      -b --body <text> | What to say
    > edit <number> | Change it
  > run | Runs of GitHub Actions
    > list | Recent runs
      -w --workflow <name> | Of this workflow
      -b --branch <name> | On this branch
      -L --limit <number> | At most this many
    > view [id] | One run
      --log | Everything it printed
      --log-failed | What the failed steps printed
    > watch [id] | Follow it until it ends
      --exit-status | Fail when the run fails
    > rerun [id] | Run it again
      --failed | Only the failed jobs
    > cancel [id] | Stop it
    > download [id] | Get what it made
  > workflow | Workflows of GitHub Actions
    > list | Every workflow
    > run <workflow> | Start one
      --ref <branch> | On this branch
      -f --raw-field <key=value> | Give it an input
    > view <workflow> | One workflow
  > repo | Repositories
    > clone <repo> [folder] | Copy one to this computer
    > create [name] | Make one
      --private | Only for people you choose
      --public | For everyone
    > view [repo] | Read one
      -w --web | In the browser
    > fork [repo] | Make your own copy
    > list [owner] | Someone's repositories
  > release | Releases
    > list | Every release
    > create <tag> [file…] | Make one
      -t --title <text> | The title
      -n --notes <text> | The notes
      --generate-notes | Notes from the pull requests
      -d --draft | As a draft
    > download [tag] | Get its files
    > view [tag] | Read one
  > api <path> | Any call to GitHub's API
    -X --method <method> | GET, POST, PATCH or DELETE
    -f --raw-field <key=value> | Send a text value
    -F --field <key=value> | Send a typed value
    -q --jq <query> | Pick parts of the answer
    --paginate | Every page
  > browse [path] | Open the repository in the browser
  > search | Search all of GitHub
    > repos <query…> | Repositories
    > issues <query…> | Issues
    > prs <query…> | Pull requests
    > code <query…> | Code

npm <command> | Node packages, and the scripts of package.json
  -g --global | For the whole computer
  -w --workspace <name> | In this workspace package
  --prefix <path> | In this folder
  --silent | Print less
  > install,i,add [package…] | Install packages, or everything package.json asks for
    -D --save-dev | Only needed while developing
    -g --global | For the whole computer
    -E --save-exact | This exact version
    --legacy-peer-deps | Ignore conflicts between peer dependencies
    --no-save | Without changing package.json
  > ci | Install exactly what the lock file says, from scratch
    --omit <type> | Leave out dev, optional or peer packages
  > run,run-script <script> | Run a script of package.json
    --if-present | No error when it does not exist
    -w --workspace <name> | Of this workspace package
    -- <arguments…> | Passed on to the script
  > start | Run the start script
  > test,t | Run the test script
  > uninstall,remove,rm,un <package…> | Remove packages
    -g --global | From the whole computer
  > update,up [package…] | Newer versions within the allowed range
  > outdated | Packages that have a newer version
  > list,ls [package] | What is installed
    --depth <number> | How deep
    -g --global | On the whole computer
  > init | Make a package.json
    -y --yes | Without questions
  > exec <command…> | Run a package's program
  > audit | Known security problems in the packages
    > fix | Update what can be updated
      --force | Also to versions that may break things
  > view,info <package> [field] | What the registry knows about a package
  > why,explain <package> | Why it is installed
  > publish | Publish this package
    --access <access> | public or restricted
    --tag <tag> | Under this tag instead of latest
    --dry-run | Show what would be published
  > pack | Make the file that would be published
  > version <newversion> | Raise the version and tag it
  > link [package] | Use a local folder as a package
  > config | Settings
    > get [key] | Read one
    > set <key=value> | Change one
    > list | Every one
  > cache | Downloaded packages
    > clean | Throw them away
      --force | Needed to confirm

npx <package> [arguments…] | Run a package's program without installing it
  -y --yes | Without asking to download
  -p --package <name> | From this package
  -c --call <command> | Run a command line with the package available

pnpm <command> | Node packages, fast and with shared storage
  -r --recursive | In every workspace package
  -F --filter <name> | Only in these workspace packages
  -w --workspace-root | In the top folder of the workspace
  -C --dir <path> | In this folder
  -s --silent | Print less
  > install,i | Install everything package.json asks for
    --frozen-lockfile | Fail when the lock file is not up to date
    --prod | Without development packages
    --offline | Only from what is stored
    --force | Again, from scratch
  > add <package…> | Install packages
    -D --save-dev | Only needed while developing
    -E --save-exact | This exact version
    -g --global | For the whole computer
    -w --workspace-root | In the top folder of the workspace
  > remove,rm,uninstall,un <package…> | Remove packages
  > update,up [package…] | Newer versions within the allowed range
    -L --latest | Also past the allowed range
    -i --interactive | Choose which
  > run <script> | Run a script of package.json
    --if-present | No error when it does not exist
    --parallel | In every package at once
  > test,t | Run the test script
  > start | Run the start script
  > exec <command…> | Run a program of an installed package
  > dlx <package> [arguments…] | Run a package's program without installing it
  > outdated | Packages that have a newer version
  > list,ls [package] | What is installed
  > why <package> | Why it is installed
  > audit | Known security problems in the packages
  > init | Make a package.json
  > publish | Publish this package
  > store | The shared storage
    > prune | Throw away what nothing uses
    > path | Where it is
  > approve-builds | Choose which packages may run install scripts

yarn [command] | Node packages
  > install | Install everything package.json asks for
    --frozen-lockfile | Fail when the lock file is not up to date
    --immutable | The same, in newer versions
  > add <package…> | Install packages
    -D --dev | Only needed while developing
    -E --exact | This exact version
  > remove <package…> | Remove packages
  > run <script> | Run a script of package.json
  > upgrade [package…] | Newer versions
  > why <package> | Why it is installed
  > dlx <package> | Run a package's program without installing it
  > workspaces | Every workspace package
    > foreach <command…> | Run a command in each
  > init | Make a package.json

node [file] [arguments…] | Run JavaScript
  -e --eval <code> | Run this code
  -p --print <code> | Run this code and print its result
  -v --version | Show the version
  --watch | Run again when a file changes
  --test | Run the tests
  --env-file <file> | Read variables from a file
  --inspect [host:port] | Allow a debugger
  --inspect-brk [host:port] | The same, and wait for it
  --check | Only check for mistakes

bun <command> | Run, install and test JavaScript
  > run <script> | Run a script or a file
  > install,i | Install everything package.json asks for
  > add <package…> | Install packages
    -d --dev | Only needed while developing
  > remove <package…> | Remove packages
  > test [file…] | Run the tests
    --watch | Again when a file changes
  > build <file…> | Bundle
    --outdir <folder> | Where the result goes
  > x <package> | Run a package's program
  > init | Start a project

deno <command> | Run TypeScript and JavaScript
  > run <file> | Run a program
    -A --allow-all | Allow everything
    --allow-net [host…] | Allow the network
    --allow-read [path…] | Allow reading files
    --allow-write [path…] | Allow writing files
    --watch | Again when a file changes
  > test [file…] | Run the tests
  > fmt [file…] | Format code
  > lint [file…] | Find mistakes
  > task <name> | Run a task
  > compile <file> | Make one program file

tsc [file…] | Check and compile TypeScript
  -p --project <path> | Use this tsconfig.json
  -w --watch | Again when a file changes
  -b --build | Build projects and what they need
  --noEmit | Only check
  --init | Make a tsconfig.json
  --outDir <folder> | Where the result goes
  --strict | Every strict check
  --pretty | With colours and context

eslint [path…] | Find mistakes in JavaScript and TypeScript
  --fix | Repair what can be repaired
  -c --config <file> | Use this configuration
  --ext <extensions> | Which kinds of file
  --max-warnings <number> | Fail with more warnings than this
  --quiet | Only errors
  --cache | Only files that changed

prettier [path…] | Format code
  -w --write | Change the files
  -c --check | Only say which are not formatted
  --config <file> | Use this configuration

vite [folder] | Development server and bundler for web pages
  --port <number> | The port
  --host [host] | Also for other computers
  --open | Open the browser
  > build | Make the finished files
    --outDir <folder> | Where they go
    --watch | Again when a file changes
  > preview | Show the finished files

vitest [filter…] | Run tests
  -t --testNamePattern <pattern> | Only tests whose name matches
  -u --update | Save new snapshots
  --ui | In the browser
  --coverage | Also how much of the code is tested
  --reporter <name> | How results are shown
  --testTimeout <ms> | How long one test may take
  --maxWorkers <number> | How many at once
  > run [filter…] | Once, without watching
  > watch [filter…] | Again when a file changes
  > related <file…> | Only tests that use these files

jest [pattern…] | Run tests
  -t --testNamePattern <pattern> | Only tests whose name matches
  -u --updateSnapshot | Save new snapshots
  --watch | Again when a file changes
  --coverage | Also how much of the code is tested
  -i --runInBand | One after the other

playwright <command> | Test web pages in real browsers
  > test [filter…] | Run the tests
    -g --grep <pattern> | Only tests whose name matches
    --headed | Show the browser
    --ui | In a window where you can step through them
    --debug | Step by step
    --project <name> | Only this project
    --workers <number> | How many at once
    --last-failed | Only those that failed last time
    --update-snapshots | Save new snapshots
  > install [browser…] | Download the browsers
    --with-deps | Also what they need on Linux
  > codegen [url] | Write a test by clicking
  > show-report [folder] | The last report
  > show-trace [file] | What happened in a test

docker <command> | Run programs in containers
  > run <image> [command…] | Start a new container
    -d --detach | In the background
    -i --interactive | Keep its input open
    -t --tty | With a terminal
    --rm | Remove it when it ends
    -p --publish <host:container> | Open a port
    -v --volume <host:container> | Share a folder
    -e --env <name=value> | Set a variable
    --env-file <file> | Read variables from a file
    --name <name> | Name it
    --network <name> | On this network
    -w --workdir <path> | Start in this folder
    -u --user <user> | As this user
    --entrypoint <command> | Another start command
    --restart <policy> | no, always, on-failure or unless-stopped
  > build <folder> | Make an image from a Dockerfile
    -t --tag <name> | Name it
    -f --file <file> | Another Dockerfile
    --no-cache | From scratch
    --build-arg <name=value> | Set a build variable
    --target <stage> | Only up to this stage
    --platform <platform> | For this kind of computer
  > ps | Running containers
    -a --all | Also stopped ones
    -q --quiet | Only their ids
  > images | Images on this computer
  > exec <container> <command…> | Run a command in a running container
    -i --interactive | Keep its input open
    -t --tty | With a terminal
    -u --user <user> | As this user
  > logs <container> | What it printed
    -f --follow | And what it prints from now on
    -n --tail <number> | Only the last lines
    --since <time> | Only newer, for example 10m
  > stop <container…> | Stop it
  > start <container…> | Start it again
  > restart <container…> | Stop and start it
  > rm <container…> | Remove stopped containers
    -f --force | Also running ones
    -v --volumes | With their unnamed volumes
  > rmi <image…> | Remove images
    -f --force | Even when used
  > pull <image> | Download an image
  > push <image> | Upload an image
  > tag <image> <name> | Give an image another name
  > inspect <name…> | Everything about a container or an image
  > cp <from> <to> | Copy files to or from a container
  > login [server] | Sign in to a registry
  > stats [container…] | Memory and processor use
  > system | All of Docker
    > df | Disk use
    > prune | Remove everything that is not used
      -a --all | Also images without a container
      --volumes | Also volumes
  > volume | Storage that outlives containers
    > ls | Every volume
    > rm <name…> | Remove volumes and what is in them
    > prune | Remove the ones nothing uses
  > network | Networks between containers
    > ls | Every network
    > create <name> | Make one
    > rm <name…> | Remove networks
  > compose | Several containers from compose.yaml
    -f --file <file> | Another file
    -p --project-name <name> | Another project name
    > up [service…] | Start everything
      -d --detach | In the background
      --build | Build the images first
      --force-recreate | New containers even when nothing changed
    > down | Stop and remove the containers
      -v --volumes | Also the volumes and what is in them
    > ps | The containers
    > logs [service…] | What they printed
      -f --follow | And what they print from now on
    > build [service…] | Build the images
    > exec <service> <command…> | Run a command in one
    > run <service> [command…] | Start one for a single command
    > restart [service…] | Stop and start
    > stop [service…] | Stop
    > pull [service…] | Download the images
    > config | The file as Docker reads it

kubectl <command> | Control Kubernetes
  -n --namespace <name> | In this namespace
  --context <name> | On this cluster
  > get <kind> [name] | List things
    -o --output <format> | wide, yaml, json or name
    -A --all-namespaces | In every namespace
    -w --watch | Follow changes
    -l --selector <label=value> | Only with this label
  > describe <kind> [name] | Everything about one
  > logs <pod> | What it printed
    -f --follow | And what it prints from now on
    -c --container <name> | Of this container
    --tail <number> | Only the last lines
    -p --previous | Of the one that crashed
  > apply | Make the cluster match a file
    -f --filename <file> | The file or folder
    -k --kustomize <folder> | With Kustomize
    --dry-run <mode> | Only try: client or server
  > delete <kind> [name] | Delete things
    -f --filename <file> | What is in this file
  > exec <pod> -- <command…> | Run a command in a pod
    -i --stdin | Keep its input open
    -t --tty | With a terminal
  > port-forward <pod> <local:remote> | Reach a port from this computer
  > rollout | New versions
    > status <name> | How far it is
    > restart <name> | Start every pod again
    > undo <name> | Back to the version before
  > scale <name> | How many copies
    --replicas <number> | This many
  > config | Clusters and logins
    > get-contexts | Every one
    > use-context <name> | Switch to one
    > current-context | The one in use
  > top <kind> | Memory and processor use

python [file] [arguments…] | Run Python
  -m <module> | Run a module, for example venv or pip
  -c <code> | Run this code
  -V --version | Show the version
  -i | Stay in Python afterwards
  -u | Print at once, without waiting
=python3 py

pip <command> | Python packages
  > install [package…] | Install packages
    -r --requirement <file> | Everything a file lists
    -e --editable <path> | A local folder, so changes count at once
    -U --upgrade | The newest version
    --user | Only for you
  > uninstall <package…> | Remove packages
    -y --yes | Without asking
  > list | What is installed
    -o --outdated | Only what has a newer version
  > freeze | What is installed, as a requirements file
  > show <package> | About one package
=pip3

uv <command> | Python packages and projects, fast
  > add <package…> | Add to the project
    --dev | Only needed while developing
  > remove <package…> | Remove from the project
  > sync | Install what the project asks for
  > lock | Write the lock file
  > run <command…> | Run in the project's environment
  > init [name] | Start a project
  > venv [path] | Make an environment
  > pip | As pip does it
    > install [package…] | Install packages
    > list | What is installed
  > tool | Programs written in Python
    > install <package> | Install one
    > run <package> | Run one without installing it
  > python | Versions of Python
    > install [version…] | Install one
    > list | Every one

pytest [path…] | Run Python tests
  -k <expression> | Only tests whose name matches
  -x --exitfirst | Stop at the first failure
  -v --verbose | One line per test
  -q --quiet | Print less
  -s | Show what tests print
  --lf --last-failed | Only those that failed last time
  -m <marker> | Only tests with this marker

cargo <command> | Build and run Rust
  > build,b | Compile
    -r --release | Fast code, slower to build
    -p --package <name> | Only this package
  > run,r | Compile and run
    -r --release | Fast code, slower to build
    --bin <name> | This program
    -- <arguments…> | Passed on to the program
  > test,t [name] | Run the tests
  > check,c | Only check for mistakes
  > clippy | More advice about the code
    --fix | Repair what can be repaired
  > fmt | Format code
  > add <crate…> | Add a dependency
    --dev | Only for tests
  > remove,rm <crate…> | Remove a dependency
  > update | Newer versions within the allowed range
  > new <path> | Start a project
    --lib | A library
  > install <crate> | Install a program
  > doc | Make the documentation
    --open | And open it
  > clean | Delete what was built

go <command> | Build and run Go
  > build [package…] | Compile
    -o <file> | The file to write
  > run <package> [arguments…] | Compile and run
  > test [package…] | Run the tests
    -v | Every test by name
    -run <pattern> | Only tests whose name matches
    -race | Look for data races
    -cover | Also how much of the code is tested
  > mod | The module and what it needs
    > init <path> | Start a module
    > tidy | Add what is missing, remove what is not used
    > download | Download what it needs
  > get <package…> | Add or change a dependency
  > install <package…> | Install a program
  > fmt [package…] | Format code
  > vet [package…] | Find likely mistakes

dotnet <command> | Build and run .NET
  --info | Versions and where they are
  --version | Show the version
  > build [project] | Compile
    -c --configuration <name> | Debug or Release
    -o --output <folder> | Where the result goes
    --no-restore | Without getting packages first
  > run | Compile and run
    --project <path> | This project
    -c --configuration <name> | Debug or Release
    -- <arguments…> | Passed on to the program
  > test [project] | Run the tests
    --filter <expression> | Only tests that match
    --no-build | Without compiling first
  > watch <command> | Again when a file changes
  > restore [project] | Get the packages
  > publish [project] | Make the finished program
    -c --configuration <name> | Debug or Release
    -r --runtime <id> | For this system, for example linux-x64
    --self-contained | With .NET inside
  > new <template> | Start from a template
    -n --name <name> | Its name
    -o --output <folder> | Where it goes
    > list | Every template
  > add | Add to a project
    > package <name> | A package
      -v --version <version> | This version
    > reference <project> | Another project
  > sln | The solution file
    > add <project…> | Add projects
    > list | Its projects
  > ef | Entity Framework
    > migrations | Changes of the database
      > add <name> | Make one
      > list | Every one
      > remove | Remove the last one
    > database | The database
      > update [migration] | Bring it up to date
  > tool | Programs made with .NET
    > install <package> | Install one
      -g --global | For you, everywhere
    > restore | The ones this folder asks for
  > clean | Delete what was built
  > format | Format code
  > nuget | NuGet
    > push <file> | Publish a package

curl <url…> | Call a web address
  -X --request <method> | GET, POST, PUT, PATCH or DELETE
  -H --header <header> | Send a header
  -d --data <data> | Send this; makes it a POST
  --data-raw <data> | The same, where @ has no meaning
  --json <data> | Send and expect JSON
  -F --form <name=value> | Send a form or a file
  -o --output <file> | Save to this file
  -O --remote-name | Save under its own name
  -L --location | Follow redirects
  -i --include | Also the headers of the answer
  -I --head | Only the headers
  -s --silent | Without progress or errors
  -S --show-error | Errors even when silent
  -f --fail | Fail when the server says so
  -v --verbose | Everything that is sent and received
  -k --insecure | Trust any certificate
  -u --user <name:password> | Sign in
  --max-time <seconds> | Give up after this long
  --retry <number> | Try again this often
=curl.exe

ssh <destination> [command…] | A shell on another computer
  -p <port> | Another port
  -i <file> | Use this key
  -L <local:host:remote> | Reach a port of the other side from here
  -R <remote:host:local> | Reach a port of this side from there
  -D <port> | Use it as a proxy
  -N | Only forward ports
  -f | Go to the background
  -t | With a terminal, also for a command
  -A | Let it use your keys
  -J <host> | Go through this computer
  -v | Say what happens
  -o <option> | Set any option

scp <from…> <to> | Copy files between computers
  -r | Folders too
  -P <port> | Another port
  -i <file> | Use this key
  -p | Keep times and permissions
  -C | Compress on the way

ssh-keygen | Make and manage SSH keys
  -t <type> | ed25519 is the usual choice
  -b <bits> | How long
  -C <comment> | A note in the key
  -f <file> | Where it is kept
  -R <host> | Forget a computer's key
  -l | Show a key's fingerprint

tar [file…] | Pack and unpack archives
  -c --create | Make an archive
  -x --extract | Unpack
  -t --list | What is in it
  -f --file <archive> | The archive
  -z --gzip | With gzip, for .tar.gz
  -j --bzip2 | With bzip2
  -J --xz | With xz
  -v --verbose | Name every file
  -C --directory <folder> | Work in this folder
  --exclude <pattern> | Leave these out
  --strip-components <number> | Drop this many folders from the names

cmake [folder] | Prepare and build C and C++
  -S <folder> | The source
  -B <folder> | Where to build
  -G <generator> | What to make files for
  -D <name=value> | Set a value
  --build <folder> | Build what was prepared
  --config <name> | Debug or Release
  -j --parallel [number] | How many at once
  --install <folder> | Install what was built

make [target…] | Build what a Makefile describes
  -j --jobs [number] | How many at once
  -f --file <file> | Another Makefile
  -C --directory <folder> | In this folder
  -n --dry-run | Show what would run
  -B --always-make | Build everything again
  -k --keep-going | Go on after an error

terraform <command> | Infrastructure as code
  > init | Prepare this folder
    -upgrade | Newer versions of what it uses
  > plan | What would change
    -out <file> | Save the plan
    -var <name=value> | Set a variable
    -destroy | What removing everything would do
  > apply [plan] | Make the changes
    -auto-approve | Without asking
  > destroy | Remove everything
  > fmt | Format the files
    -recursive | Also in folders below
  > validate | Check for mistakes
  > output [name] | What it gives back
  > state | What Terraform knows
    > list | Everything it manages
    > show <address> | One of them
    > rm <address> | Stop managing one
  > workspace | Separate states
    > list | Every one
    > select <name> | Switch

az <command> | Microsoft Azure
  -o --output <format> | json, table, tsv or yaml
  --query <query> | Pick parts of the answer
  > login | Sign in
  > account | Subscriptions
    > list | Every one
    > set | Choose one
      -s --subscription <name> | This one
    > show | The one in use
  > group | Resource groups
    > list | Every one
    > create | Make one
    > delete | Delete one with everything in it

winget <command> | Programs for Windows
  > install <name> | Install one
    --id <id> | By its exact id
    -e --exact | Only an exact match
  > upgrade [name] | Newer versions
    --all | Of everything
  > search <text> | Find one
  > list | What is installed
  > uninstall <name> | Remove one
  > show <name> | About one

rg <pattern> [path…] | Search text in files, fast
  -i --ignore-case | Capitals do not matter
  -S --smart-case | Capitals matter only when you type one
  -w --word-regexp | Whole words
  -F --fixed-strings | Plain text, not a pattern
  -l --files-with-matches | Only the names of files
  -c --count | How many per file
  -n --line-number | With line numbers
  -A --after-context <lines> | Lines after
  -B --before-context <lines> | Lines before
  -C --context <lines> | Lines around
  -g --glob <glob> | Only these files; ! leaves them out
  -t --type <type> | Only this kind of file
  -v --invert-match | Lines that do not match
  -u --unrestricted | Also ignored files
  --hidden | Also hidden files
  --files | Only list the files it would search

fd [pattern] [path…] | Find files by name
  -e --extension <extension> | Only with this extension
  -t --type <type> | f for files, d for folders
  -H --hidden | Also hidden files
  -I --no-ignore | Also ignored files
  -x --exec <command…> | Run a command for each

jq <filter> [file…] | Pick and change JSON
  -r --raw-output | Text without quotes
  -c --compact-output | On one line
  -s --slurp | Every input as one list
  -n --null-input | Without input
  -e --exit-status | Fail when the result is false or empty
  --arg <name> <value> | Give it a text value

code [path…] | Visual Studio Code
  -n --new-window | In a new window
  -r --reuse-window | In the window used last
  -d --diff <file> <file> | Compare two files
  -g --goto <file:line> | At this line
  -w --wait | Wait until it is closed
  -a --add <folder> | Add a folder to the window
  --install-extension <id> | Install an extension
  --list-extensions | What is installed

ollama <command> | Language models on this computer
  > run <model> [prompt] | Talk to one
  > pull <model> | Download one
  > list,ls | What is here
  > ps | What is running
  > rm <model> | Delete one
  > serve | Start the server

ade <command> | Commands of this app's terminals
  > continue | This terminal's agent conversation goes on in Sessions

claude [prompt] | Claude Code, the coding agent
  -p --print | Answer once and end
  -c --continue | The last conversation of this folder
  -r --resume [id] | Choose a conversation to go on with
  --model <model> | Which model
  --permission-mode <mode> | How much it may do without asking
  --add-dir <folder…> | Also allow this folder
  --output-format <format> | text, json or stream-json, with -p
  -v --version | Show the version
  > mcp | The tools it can reach
  > update | Get the newest version
  > doctor | Check the installation

codex [prompt] | Codex, the coding agent
  -m --model <model> | Which model
  -C --cd <folder> | Work in this folder
  -s --sandbox <mode> | What its commands may touch
  -a --ask-for-approval <policy> | When it asks first
  -i --image <file…> | Show it a picture
  > resume [id] | Go on with a conversation
    --last | The newest one
  > exec,e [prompt] | Do one thing and end
  > login | Sign in
  > mcp | The tools it can reach

opencode [project] | OpenCode, the coding agent
  -c --continue | The last conversation
  -s --session <id> | This conversation
  -m --model <provider/model> | Which model
  > run [message…] | Do one thing and end
  > models [provider] | Every model
  > providers,auth | Logins of model providers
  > session | Conversations
  > upgrade [version] | Get the newest version
  > stats | Use and cost

gemini [prompt] | Gemini CLI, the coding agent
  -m --model <model> | Which model
  -p --prompt <text> | Answer once and end
  -r --resume [id] | Go on with a conversation
  -v --version | Show the version
`;

#!/bin/sh
# Run as the normal Pi login. Only nginx administration needs sudo.
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
cd /home/paneluser/apps/panel-comics
src=panel-lan.conf
site=/etc/nginx/sites-available/panel-lan
link=/etc/nginx/sites-enabled/panel-lan
domain=panel.lan.example.com
ip=192.168.50.10
test "$(hostname)" = panelhost
test "$(id -un)" = paneluser
test -r /etc/nginx/snippets/ssl-lan-wildcard.conf
test -f "$src" && test ! -L "$src" || exit 1
test -f public/library/index.json
exec 9<.
flock -n 9

check_site() {
    curl --silent --show-error --fail --noproxy '*' --max-time 8 \
        --resolve "$domain:443:$ip" "https://$domain/library/index.json" \
        | cmp -s public/library/index.json -
}

if test -L "$link" && test "$(readlink "$link")" = "$site" && cmp -s "$site" "$src"; then
    check_site
    echo "Panel is already available at https://$domain/"
    exit 0
fi
if test -e "$link" || test -L "$link" || test -L "$site"; then
    echo "A different nginx site exists. No changes made." >&2
    exit 1
fi
if test -e "$site" && ! cmp -s "$site" "$src"; then
    echo "Refusing to overwrite an existing nginx configuration." >&2
    exit 1
fi
curl --silent --show-error --fail --noproxy '*' --max-time 8 \
    "http://$ip:8731/library/index.json" | cmp -s public/library/index.json -

sudo -v
sudo /usr/sbin/nginx -t
if ! test -e "$site"; then
    sudo install -o root -g root -m 0644 "$src" "$site"
fi
cmp "$site" "$src"
undo() {
    if test -L "$link" && test "$(readlink "$link")" = "$site" && cmp -s "$site" "$src"; then
        echo "Disabling only the new Panel site after a failed check." >&2
        sudo unlink "$link"
        sudo /usr/sbin/nginx -t && sudo systemctl reload nginx
    fi
}
sudo ln -sT "$site" "$link"
trap undo EXIT
trap 'exit 1' INT TERM HUP
sudo /usr/sbin/nginx -t
sudo systemctl reload nginx
for attempt in 1 2 3 4 5; do
    sleep 1
    if check_site; then
        trap - EXIT INT TERM HUP
        echo "Panel is available at https://$domain/"
        exit 0
    fi
done
echo "The HTTPS certificate or library check failed." >&2
exit 1

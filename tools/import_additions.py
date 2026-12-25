"""Import only the three additional volumes into Panel's local staging area."""

import json
from concurrent.futures import ThreadPoolExecutor

from import_archives import LIBRARY, STAGE, ensure_dir, prepare, save

ADDITIONS = [
    (
        "new-avengers-vol-1", "New Avengers · Том 1",
        "New Avengers by Jonathan Hickman v01 (2019) (Digital) (F) (Asgard-Empire).cbz", 303,
    ),
    (
        "new-avengers-vol-2", "New Avengers · Том 2",
        "New Avengers by Jonathan Hickman v02 (2019) (Digital) (Asgard-Empire).cbz", 271,
    ),
    (
        "secret-wars-tpb", "Secret Wars (TPB)",
        "Secret Wars (TPB) (2016) GetComics.INFO.cbr", 283,
    ),
]


def main():
    ensure_dir(STAGE)
    ensure_dir(LIBRARY)
    with ThreadPoolExecutor(max_workers=2) as pool:
        records = list(pool.map(prepare, ADDITIONS))
    data = json.dumps(records, ensure_ascii=False, indent=2) + "\n"
    save(STAGE / "additions.json", data.encode("utf-8"))


if __name__ == "__main__":
    main()

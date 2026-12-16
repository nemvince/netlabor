---
title: Classroom setup
description: Prepare a small set of images and templates once, then let students create and run labs with a few clicks.
---

This page is the short path from a fresh cluster to students building labs. Do the preparation as an
administrator once; students only sign in, create a project, add devices, and start them.

## 1. Prepare the class images and templates

Pick the small set of images your course actually uses and make sure each has a global template.
Students should see those templates in the workspace palette and nothing they cannot run.

- **Built-in presets:** a fresh controller shows the setup wizard, which downloads a base OS image
  and builds presets such as the Debian desktop, Debian server, Ubuntu workstation, and network-ops
  image. Each completed build automatically creates a global device template.
- **After a scripted install:** if you installed with `NB_ADMIN_PASSWORD`, the setup wizard is
  skipped. Open **Library → Appliances**, download a base image, and run a build; it still creates
  the global template automatically.
- **Your own images:** upload a qcow2, ISO, IOU, or Dynamips image under **Library → Images**, then
  create a global template under **Library → Device templates** and point its required image at
  that upload. Creating a node from the template fills in the image automatically.
- **GNS3 appliance bundles:** `bun run import:appliances --dir <path>` imports images and built-in
  templates together. See [Templates](/templates#imported-appliances).

On the shared NFS deployment, upload or build once on the head node. Every worker reads the same
image, and when a student starts a node the controller verifies the image on that node's compute
automatically. With local per-compute image storage, the first node start on another compute also
fetches the image from the controller or a peer, so `image.sync` is not a student step either.

Clean up the palette: delete built-in templates your class does not use from **Library → Device
templates**. Templates whose required image is missing, or whose host setup (NAT bridge, cloud
interfaces) is unavailable, are disabled in the palette instead of failing when a student clicks
them.

## 2. Give students simple accounts

Students need an account and a role. They do not need administrator access or a compute token.

- **Single sign-on:** configure the provider under **Settings → Single sign-on**. For a class that
  should start working immediately, set **Default role** to `editor` (students create and operate
  their own labs) or `viewer` (read-only). Leave it empty to keep new accounts in `pending` until an
  administrator approves them from **Settings → Users**. Group mappings can assign roles by
  IdP group.
- **Local accounts:** create them under **Settings → Users** and tick the `editor` or `viewer`
  global role. Use **Groups** to put classmates together, then grant the group a project role from
  the project's **Settings → Access** tab if they should share a project.

`editor` can create projects, add and start nodes, open consoles, link devices, and save files, but
cannot export project archives or manage the controller.

## 3. Give students a starting point (optional)

You can pre-build a lab blueprint once:

1. Create a project, add the devices and links you want students to start from, and save it.
2. Open the workspace **More → Templates** dialog and capture the project as a template.
3. Students open **More → Templates**, choose that template, name their copy, and get their own
   project with fresh IDs.

For a read-only demo instead, create a share link from the project's **Settings → Access** tab.

## What a student actually does

1. Sign in with their account or single sign-on.
2. Open **Projects → New project**, enter a name, and choose **Create project**. Only the name is
   required; pool, variables, and automation are under **Advanced options**. With no pool selected,
   nodes are placed on the least loaded online compute automatically.
3. Open the new project, find the prepared device in the **Palette**, and drag it onto the canvas or
   double-click it.
4. Select the device and choose **Start** in the inspector, or use **Start all**. The console opens
   automatically when the template enables it. Templates with missing images or unavailable host
   setup are disabled in the palette; the inspector shows each node's status.
5. Use **Connect** in the toolbar (or drag between node ports) to link devices. A link becomes
   `active` once both endpoints are started.
